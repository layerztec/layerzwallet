// The package replaces the global URL with a polyfill that leaves hosts as typed (a look-alike domain is shown as the
// real one): Expo's own is put back. `require`, because an `import` would run before the globals are saved.
const { URL, URLSearchParams } = globalThis;
require('@walletconnect/react-native-compat');
Object.assign(globalThis, { URL, URLSearchParams });
