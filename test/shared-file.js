/** Il posto condiviso, con le stesse regole di Dropbox. `fail` interrompe una volta: prima o dopo aver scritto. */
export function sharedFile() {
  let file = null;
  let version = 0;
  const remote = {
    fail: '', beforeUpload: null,
    async download(rev) {
      if (!file) return null;
      return file.rev === rev ? { rev } : file;
    },
    async upload(bytes, rev) {
      await remote.beforeUpload?.();
      const fail = remote.fail;
      remote.fail = '';
      if (fail === 'prima') throw new Error('rete assente');
      if ((file?.rev ?? null) !== rev) return null;
      file = { rev: `v${version += 1}`, bytes };
      if (fail === 'dopo') throw new Error('risposta persa');
      return file.rev;
    },
    remove: () => { file = null; },
    content: () => file.bytes,
  };
  return remote;
}
