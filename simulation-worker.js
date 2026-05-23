let pyodideReadyPromise = null;
let pyodide = null;

function postProgress(percent, message) {
  self.postMessage({ type: 'progress', percent, message });
}

// Python вызывает эту JS-функцию, а не postMessage напрямую.
// Так в Web Worker попадает обычный клонируемый объект, а не PyProxy/Python dict.
self.pyProgress = function pyProgress(percent, message) {
  self.postMessage({
    type: 'progress',
    percent: Number(percent),
    message: String(message),
  });
};

async function initPyodide() {
  postProgress(8, 'Загружаем Pyodide');
  importScripts('https://cdn.jsdelivr.net/pyodide/v0.29.0/full/pyodide.js');
  pyodide = await loadPyodide({ indexURL: 'https://cdn.jsdelivr.net/pyodide/v0.29.0/full/' });
  postProgress(35, 'Загружаем NumPy и SciPy');
  await pyodide.loadPackage(['numpy', 'scipy']);
  postProgress(100, 'Python-среда готова');
  self.postMessage({ type: 'ready' });
}

pyodideReadyPromise = initPyodide().catch((err) => {
  self.postMessage({ type: 'error', error: String(err?.stack || err) });
});

const PYTHON_CODE = String.raw`
import json
import numpy as np
import scipy.sparse as sp
import scipy.sparse.linalg as spla
from js import pyProgress

params = json.loads(params_json)

def progress(percent, message):
    pyProgress(float(percent), str(message))

Nx = int(params.get("nx", 110))
Ny = int(params.get("ny", 75))
Nx = max(70, min(220, Nx))
Ny = max(50, min(150, Ny))

dx = dy = 0.05
wavelength = float(params.get("wavelength", 1.5))
omega = 2 * np.pi / wavelength
pml_width = max(8, int(min(Nx, Ny) * 0.16))

cx = int(Nx * 0.58)
cy = Ny // 2
R_hidden = int(params.get("rHidden", 8))
R_cloak = int(params.get("rCloak", 20))
R_hidden = max(4, min(R_hidden, int(min(Nx, Ny) * 0.16)))
R_cloak = max(R_hidden + 4, min(R_cloak, int(min(Nx, Ny) * 0.38)))

cloak_strength = float(params.get("cloakStrength", 0.35))
loss_bg = float(params.get("lossBg", 0.08))
source_x = max(pml_width + 4, int(Nx * 0.18))
beam_width = float(params.get("beamWidth", 18))
source_amplitude = 25.0j

def add_pml(eps, mu):
    for i in range(Nx):
        for j in range(Ny):
            dist_x = min(i, Nx - 1 - i)
            dist_y = min(j, Ny - 1 - j)
            dist = min(dist_x, dist_y)
            if dist < pml_width:
                sigma = 0.55 * ((pml_width - dist) / pml_width) ** 3
                eps[i, j] += 1j * sigma
                mu[i, j] += 1j * sigma
    return eps, mu

def make_medium(mode="cloak"):
    eps = np.ones((Nx, Ny), dtype=complex) * (1.0 + 1j * loss_bg)
    mu = np.ones((Nx, Ny), dtype=complex)

    x = np.arange(Nx)[:, None]
    y = np.arange(Ny)[None, :]
    r = np.sqrt((x - cx) ** 2 + (y - cy) ** 2)
    theta = np.arctan2(y - cy, x - cx)

    hidden = r < R_hidden
    shell = (r >= R_hidden) & (r <= R_cloak)

    if mode in ("object", "cloak"):
        eps[hidden] = 1.0 + 3.0j
        mu[hidden] = 1.0 + 0.4j

    if mode == "cloak":
        s = (r - R_hidden) / (R_cloak - R_hidden)
        smooth_ring = np.sin(np.pi * s) ** 2
        angular_guide = 0.35 + 0.65 * np.sin(theta) ** 2
        n_shell = 1.0 + cloak_strength * smooth_ring * angular_guide
        eps[shell] = n_shell[shell] ** 2 + 1j * loss_bg
        mu[shell] = 1.0

    return add_pml(eps, mu)

def make_source():
    b = np.zeros(Nx * Ny, dtype=complex)
    yy = np.arange(Ny)
    envelope = np.exp(-((yy - cy) / beam_width) ** 2)
    for j in range(Ny):
        b[source_x * Ny + j] = source_amplitude * envelope[j]
    return b

def solve_fdfd(eps, mu):
    N = Nx * Ny
    d_main = np.zeros(N, dtype=complex)
    d_xp = np.zeros(N, dtype=complex)
    d_xm = np.zeros(N, dtype=complex)
    d_yp = np.zeros(N, dtype=complex)
    d_ym = np.zeros(N, dtype=complex)

    for i in range(Nx):
        for j in range(Ny):
            k = i * Ny + j
            mu_xp = (mu[i, j] + mu[i + 1, j]) / 2 if i < Nx - 1 else mu[i, j]
            mu_xm = (mu[i, j] + mu[i - 1, j]) / 2 if i > 0 else mu[i, j]
            mu_yp = (mu[i, j] + mu[i, j + 1]) / 2 if j < Ny - 1 else mu[i, j]
            mu_ym = (mu[i, j] + mu[i, j - 1]) / 2 if j > 0 else mu[i, j]

            d_main[k] = (
                omega ** 2 * eps[i, j]
                - (1 / mu_xp + 1 / mu_xm) / dx ** 2
                - (1 / mu_yp + 1 / mu_ym) / dy ** 2
            )
            if i < Nx - 1:
                d_xp[k] = (1 / mu_xp) / dx ** 2
            if i > 0:
                d_xm[k] = (1 / mu_xm) / dx ** 2
            if j < Ny - 1:
                d_yp[k] = (1 / mu_yp) / dy ** 2
            if j > 0:
                d_ym[k] = (1 / mu_ym) / dy ** 2

    A = sp.diags(
        [d_main, d_xp[:-Ny], d_xm[Ny:], d_yp[:-1], d_ym[1:]],
        [0, Ny, -Ny, 1, -1],
        format="csc",
    )
    return spla.spsolve(A, make_source()).reshape((Nx, Ny))

def arr(a, digits=6):
    return np.round(np.asarray(a, dtype=float), digits).ravel(order="C").tolist()

progress(12, "Создаём пустую среду")
eps_empty, mu_empty = make_medium("empty")
progress(20, "Решаем FDFD: пустая среда")
E_empty = solve_fdfd(eps_empty, mu_empty)

progress(42, "Создаём объект без оболочки")
eps_object, mu_object = make_medium("object")
progress(50, "Решаем FDFD: объект без оболочки")
E_object = solve_fdfd(eps_object, mu_object)

progress(70, "Создаём объект с оболочкой")
eps_cloak, mu_cloak = make_medium("cloak")
progress(78, "Решаем FDFD: объект с оболочкой")
E_cloak = solve_fdfd(eps_cloak, mu_cloak)

progress(92, "Готовим данные для графиков")
amp_empty = np.abs(E_empty)
amp_object = np.abs(E_object)
amp_cloak = np.abs(E_cloak)

dev_object = amp_object - amp_empty
dev_cloak = amp_cloak - amp_empty

x1 = min(max(cx + R_cloak + 5, 0), Nx - 1)
x2 = max(x1 + 1, Nx - pml_width - 5)
y1 = max(cy - R_hidden, 0)
y2 = min(cy + R_hidden + 1, Ny)
rms_object = float(np.sqrt(np.mean(dev_object[x1:x2, y1:y2] ** 2)))
rms_cloak = float(np.sqrt(np.mean(dev_cloak[x1:x2, y1:y2] ** 2)))
reduction = float(100 * (1 - rms_cloak / rms_object)) if rms_object > 1e-12 else 0.0

n_deviation = np.sqrt(np.maximum(np.real(eps_cloak), 0)) - 1.0
inner = np.abs(dev_object[pml_width:Nx-pml_width, pml_width:Ny-pml_width])
dev_limit = float(max(np.percentile(inner, 98), 1e-9)) if inner.size else float(max(np.max(np.abs(dev_object)), 1e-9))
anim_limit = float(max(np.max(np.abs(E_object)), np.max(np.abs(E_cloak))) * 0.28)
x_probe = int(min(cx + R_cloak + 10, Nx - pml_width - 4))

result = {
    "nx": Nx,
    "ny": Ny,
    "geometry": {"cx": cx, "cy": cy, "rHidden": R_hidden, "rCloak": R_cloak},
    "paramsUsed": {
        "dx": dx, "dy": dy, "omega": float(omega), "pmlWidth": pml_width,
        "cloakStrength": cloak_strength, "lossBg": loss_bg, "sourceX": source_x,
        "beamWidth": beam_width,
    },
    "objectRe": arr(np.real(E_object)),
    "objectIm": arr(np.imag(E_object)),
    "cloakRe": arr(np.real(E_cloak)),
    "cloakIm": arr(np.imag(E_cloak)),
    "nDeviation": arr(n_deviation),
    "devObject": arr(dev_object),
    "devCloak": arr(dev_cloak),
    "profileEmpty": arr(amp_empty[x_probe, :]),
    "profileObject": arr(amp_object[x_probe, :]),
    "profileCloak": arr(amp_cloak[x_probe, :]),
    "rmsObject": rms_object,
    "rmsCloak": rms_cloak,
    "reduction": reduction,
    "devLimit": dev_limit,
    "animLimit": anim_limit,
    "xProbe": x_probe,
}

json.dumps(result)
`;

self.onmessage = async (event) => {
  const { type, params } = event.data || {};
  if (type !== 'run') return;
  try {
    await pyodideReadyPromise;
    if (!pyodide) throw new Error('Pyodide не загрузился');
    pyodide.globals.set('params_json', JSON.stringify(params || {}));
    const resultJson = await pyodide.runPythonAsync(PYTHON_CODE);
    const result = JSON.parse(resultJson);
    self.postMessage({ type: 'result', result });
  } catch (err) {
    self.postMessage({ type: 'error', error: String(err?.stack || err) });
  }
};
