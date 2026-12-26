/** Dropbox finto: accessi e un file con le versioni, con gli stessi indirizzi e le stesse risposte di quello vero. */
export function fakeDropbox() {
  let version = 0;
  let requests = 0;
  const box = { file: null, offline: false, revoked: false, passes: 0 };
  const answer = (status, body, headers) => new Response(typeof body === 'object' && !(body instanceof Uint8Array) ? JSON.stringify(body) : body, { status, headers });
  box.fetch = async (address, { body, headers }) => {
    requests += 1;
    if (box.offline || box.failOn === requests) throw new TypeError('fetch failed');
    const { pathname } = new URL(address);
    if (pathname === '/oauth2/token') {
      const fields = Object.fromEntries(new URLSearchParams(String(body)));
      if (fields.grant_type === 'authorization_code') {
        if (fields.code !== 'buono' || !fields.code_verifier) return answer(400, { error: 'invalid_grant' });
        box.revoked = false;
        return answer(200, { access_token: 'breve', expires_in: 14400, refresh_token: 'accesso-lungo' });
      }
      if (box.revoked || fields.refresh_token !== 'accesso-lungo') return answer(400, { error: 'invalid_grant' });
      box.passes += 1;
      return answer(200, { access_token: 'breve', expires_in: 14400 });
    }
    if (headers.Authorization !== 'Bearer breve') return answer(401, { error_summary: 'invalid_access_token/' });
    if (pathname === '/2/files/delete_v2') {
      box.file = null;
      return answer(200, {});
    }
    if (pathname === '/2/files/download') {
      return box.file ? answer(200, box.file.bytes, { 'Dropbox-API-Result': JSON.stringify({ rev: box.file.rev }) }) : answer(409, { error_summary: 'path/not_found/' });
    }
    const { mode } = JSON.parse(headers['Dropbox-API-Arg']);
    if ((mode === 'add' ? null : mode.update) !== (box.file?.rev ?? null)) return answer(409, { error_summary: 'path/conflict/file/' });
    box.file = { rev: `r${version += 1}`, bytes: new Uint8Array(await new Response(body).arrayBuffer()) };
    return answer(200, { rev: box.file.rev });
  };
  /** La prossima richiesta numero `n` cade. */
  box.fail = (n) => { box.failOn = requests + n; };
  return box;
}
