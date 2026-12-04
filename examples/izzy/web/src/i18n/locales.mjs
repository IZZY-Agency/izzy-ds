// The app's locales: en and fr (izzy.agency's own), plus izzy-ds's pseudo-locale when its rendered stage builds the app.
export const locales = ['en', 'fr', ...(process.env.IZZY_DS_PSEUDO === '1' ? ['en-XA'] : [])];
