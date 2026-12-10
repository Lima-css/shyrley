const { key, normalize } = ShyrleyAdvisorProfile;
const form = document.getElementById('setup-form');
const nameInput = document.getElementById('setup-name');
const accountInput = document.getElementById('setup-account');
const save = document.getElementById('setup-save');
const status = document.getElementById('setup-status');

chrome.storage.local.get(key).then((data) => {
  const saved = normalize(data[key]?.name, data[key]?.account);
  if (saved && !nameInput.value && !accountInput.value) {
    nameInput.value = saved.name;
    accountInput.value = saved.account;
  }
}).catch(() => {});

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (save.disabled) return;
  const profile = normalize(nameInput.value, accountInput.value);
  if (!profile) {
    status.textContent = 'Ingresa tu nombre y una cuenta E válida, sin espacios ni símbolos.';
    return;
  }
  save.disabled = true;
  try {
    await chrome.storage.local.set({ [key]: profile });
    accountInput.value = profile.account;
    status.textContent = 'Perfil guardado. Vuelve a Laraigo para empezar a usar Shyrley.';
  } catch {
    status.textContent = 'No se pudo guardar el perfil. Intenta nuevamente.';
  } finally {
    save.disabled = false;
  }
});
