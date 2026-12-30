// Pagina admin standalone del relay: servita dal Worker su GET /admin,
// nessuna risorsa esterna (CSP default-src 'none'), token di sessione solo
// in memoria JS (mai localStorage/cookie), passkey con verifica utente.
// Serve a creare inviti monouso senza PC; il codice in chiaro esiste solo
// nella risposta e in questa pagina finché resta aperta.
export const ADMIN_PAGE = `<!doctype html>
<html lang="it"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>oplay relay — admin</title>
<style>
body{font-family:system-ui,sans-serif;background:#0a0a0b;color:#f2f2f8;margin:0;padding:24px}
main{max-width:560px;margin:auto;display:grid;gap:16px}
section{background:#15151a;border:1px solid #2a2a33;border-radius:14px;padding:16px;display:grid;gap:10px}
h1{font-size:20px;margin:0}h2{font-size:15px;margin:0}
input,select,button{font:inherit;border-radius:10px;padding:10px 12px;border:1px solid #2a2a33;background:#1d1d24;color:#f2f2f8}
button{cursor:pointer;font-weight:700}button:disabled{opacity:.5}
code{word-break:break-all;background:#0a0a0b;padding:10px;border-radius:10px;display:block}
small{color:#a7a7b5;line-height:1.5}pre{white-space:pre-wrap;word-break:break-all;font-size:12px}
</style></head><body><main>
<h1>oplay relay — admin</h1>
<section><h2>Accesso</h2>
<button id="login">Entra con passkey</button>
<small>Solo prima registrazione: incolla il token bootstrap operatore,
poi registra la passkey. Dopo la registrazione il bootstrap non è più
admin normale: in emergenza serve prima la finestra temporanea
RELAY_ADMIN_EMERGENCY_UNTIL impostata dall'operatore. Il token non
viene salvato.</small>
<input id="bootstrap" type="password" placeholder="token bootstrap operatore" autocomplete="off">
<button id="register">Registra passkey</button>
<small id="authState">Non autenticato.</small></section>
<section><h2>Invito monouso</h2>
<select id="kind"><option value="link">Link remoto (24 ore)</option>
<option value="qr">Di persona (15 minuti)</option></select>
<button id="invite" disabled>Crea invito</button>
<code id="inviteOut" hidden></code>
<button id="copy" hidden>Copia link invito</button>
<small>Il link contiene il codice nel frammento (#): non arriva al server
né ai log. Chi lo apre registra la propria installazione una sola volta.</small></section>
<section><h2>Revoca installazione</h2>
<input id="installId" placeholder="inst_…" autocomplete="off">
<button id="revoke" disabled>Revoca</button></section>
<section><h2>Audit (90 giorni)</h2>
<button id="audit" disabled>Mostra ultimi eventi</button>
<pre id="auditOut"></pre></section>
</main><script>
let session = '';
const $ = (id) => document.getElementById(id);
const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)))
  .replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/, '');
const unb64u = (s) => Uint8Array.from(
  atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
async function post(path, body, auth) {
  const headers = { 'content-type': 'application/json' };
  if (auth) headers.authorization = 'Bearer ' + auth;
  const res = await fetch(path, { method: 'POST', headers, body: JSON.stringify(body || {}) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
  return data;
}
function setSession(token, label) {
  session = token;
  $('authState').textContent = label;
  for (const id of ['invite', 'revoke', 'audit']) $(id).disabled = !token;
}
$('register').onclick = async () => {
  try {
    const boot = $('bootstrap').value.trim();
    if (!boot) throw new Error('token bootstrap mancante');
    const opt = await post('/install/admin/passkey/register-options', {}, boot);
    const cred = await navigator.credentials.create({ publicKey: {
      challenge: new TextEncoder().encode(opt.challenge),
      rp: opt.rp,
      user: { id: unb64u(opt.user.id), name: opt.user.name, displayName: opt.user.displayName },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
      authenticatorSelection: { userVerification: 'required', residentKey: 'preferred' },
      attestation: 'none', timeout: 120000,
    }});
    await post('/install/admin/passkey/register', {
      challenge: opt.challenge,
      attestationObject: b64u(cred.response.attestationObject),
      clientDataJSON: b64u(cred.response.clientDataJSON),
    }, boot);
    $('bootstrap').value = '';
    $('authState').textContent = 'Passkey registrata: ora entra con la passkey.';
  } catch (e) { $('authState').textContent = 'Errore: ' + e.message; }
};
$('login').onclick = async () => {
  try {
    const opt = await post('/install/admin/passkey/auth-options', {});
    const cred = await navigator.credentials.get({ publicKey: {
      challenge: new TextEncoder().encode(opt.challenge),
      allowCredentials: [{ type: 'public-key', id: unb64u(opt.credentialId) }],
      userVerification: 'required', timeout: 120000,
    }});
    const out = await post('/install/admin/passkey/auth', {
      challenge: opt.challenge,
      authenticatorData: b64u(cred.response.authenticatorData),
      clientDataJSON: b64u(cred.response.clientDataJSON),
      signature: b64u(cred.response.signature),
    });
    setSession(out.adminToken, 'Autenticato con passkey (sessione 15 minuti).');
  } catch (e) { $('authState').textContent = 'Errore: ' + e.message; }
};
let inviteLink = '';
$('invite').onclick = async () => {
  try {
    const out = await post('/install/admin/invite', { kind: $('kind').value }, session);
    inviteLink = location.origin + '/#invite=' + out.inviteCode;
    $('inviteOut').hidden = false;
    $('inviteOut').textContent = inviteLink + '  (scade tra ' + out.expiresInMinutes + ' minuti)';
    $('copy').hidden = false;
  } catch (e) { $('inviteOut').hidden = false; $('inviteOut').textContent = 'Errore: ' + e.message; }
};
$('copy').onclick = () => navigator.clipboard.writeText(inviteLink);
$('revoke').onclick = async () => {
  try {
    await post('/install/admin/revoke', { installId: $('installId').value.trim() }, session);
    $('authState').textContent = 'Installazione revocata.';
  } catch (e) { $('authState').textContent = 'Errore: ' + e.message; }
};
$('audit').onclick = async () => {
  try {
    const out = await post('/install/admin/audit', { limit: 50 }, session);
    $('auditOut').textContent = out.events
      .map((e) => new Date(e.at).toISOString() + ' ' + e.type + ' ' + e.outcome + ' ' + (e.installId || ''))
      .join('\\n');
  } catch (e) { $('auditOut').textContent = 'Errore: ' + e.message; }
};
</script></body></html>`;
