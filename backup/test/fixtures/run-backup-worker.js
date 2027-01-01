import { runBackup } from "../../src/backup.js";

/**
 * Test-only Worker: runs runBackup in workerd against a real (local) R2 binding with a snapshot
 * posted by the test, so encryption and storage are exercised without a database.
 */

function corruptingBucket(bucket) {
  return {
    put: (...args) => bucket.put(...args),
    delete: (key) => bucket.delete(key),
    async get(key) {
      const object = await bucket.get(key);
      if (!object) return null;
      const bytes = new Uint8Array(await object.arrayBuffer());
      bytes[bytes.length - 1] ^= 0xff;
      return { arrayBuffer: async () => bytes.buffer };
    },
  };
}

export default {
  async fetch(request, env) {
    const { snapshot, now, corruptReadBack } = await request.json();
    try {
      const manifest = await runBackup({
        snapshot,
        bucket: corruptReadBack ? corruptingBucket(env.BACKUPS) : env.BACKUPS,
        recipientPem: env.RECIPIENT_PUBLIC_KEY,
        now: new Date(now),
      });
      return Response.json({ manifest });
    } catch (error) {
      return Response.json({ error: error.message }, { status: 500 });
    }
  },
};
