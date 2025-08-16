const admin = require("firebase-admin");
const serviceAccount = require("../firebase-adminsdk.json");

admin.initializeApp({
  credential: admin.credential.cert(serviceAccount),
  databaseURL: "https://yenko-travels-84d6b.firebaseio.com",
});

const db = admin.firestore();

module.exports = { db, admin };