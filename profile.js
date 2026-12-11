// Perfil local de Shyrley; no se sincroniza ni se envía a la plataforma.
globalThis.ShyrleyAdvisorProfile = (() => {
  const key = 'shyrley_advisor_profile_v1';
  function normalize(name, account) {
    const cleanName = String(name ?? '').trim().replace(/\s+/g, ' ');
    const cleanAccount = String(account ?? '').trim().toUpperCase();
    if (!cleanName || cleanName.length > 60 || !/^E[A-Z0-9]{1,23}$/.test(cleanAccount)) return null;
    return { name: cleanName, account: cleanAccount };
  }
  return Object.freeze({ key, normalize });
})();
