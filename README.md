# Nirantar CRM

This project is a React + Vite CRM web app.

**Note**: This project has been fully migrated off of Base44 and now uses Firebase for its backend (Firestore, Cloud Functions, and Firebase Auth).

## Prerequisites

1. Clone the repository
2. Install dependencies: `npm install`
3. Make sure you have the Firebase CLI installed: `npm i -g firebase-tools`
4. Set up your Firebase project via `firebase login` and `firebase use <your-project-id>`

## Environment Variables

You no longer need `VITE_BASE44_*` variables. The Firebase client is initialized in `src/lib/firebase.js`.

## Running Locally

To run the frontend:
```bash
npm run dev
```

To run the Cloud Functions locally:
```bash
cd functions
npm run build
firebase emulators:start
```

## Deployment

Deploy the frontend to Firebase Hosting and backend to Cloud Functions:
```bash
firebase deploy
```
