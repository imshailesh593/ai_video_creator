/** The tests need the Firestore emulator; this says how to start it if it is not running. */
export default async function setup() {
  const host = process.env.FIRESTORE_EMULATOR_HOST ?? '127.0.0.1:8080';
  const answer = await fetch(`http://${host}/`).catch(() => null);
  if (!answer?.ok) {
    throw new Error(
      `The Firestore emulator is not running at ${host}. Start it with:\n` +
        '  docker run -d --name avp-firestore -p 127.0.0.1:8080:8080 gcr.io/google.com/cloudsdktool/google-cloud-cli:emulators ' +
        'gcloud emulators firestore start --host-port=0.0.0.0:8080',
    );
  }
}
