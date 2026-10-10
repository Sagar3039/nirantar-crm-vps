const admin = require("firebase-admin");

if (!admin.apps.length) {
  const serviceAccountRaw = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (serviceAccountRaw) {
    try {
      const serviceAccount = typeof serviceAccountRaw === "string" && serviceAccountRaw.startsWith("{")
        ? JSON.parse(serviceAccountRaw)
        : require(serviceAccountRaw);
      admin.initializeApp({
        credential: admin.credential.cert(serviceAccount),
      });
    } catch (err) {
      console.warn("Could not parse FIREBASE_SERVICE_ACCOUNT, falling back to default credentials:", err.message);
      admin.initializeApp();
    }
  } else {
    admin.initializeApp();
  }
}

const db = admin.firestore();

module.exports = { admin, db };
