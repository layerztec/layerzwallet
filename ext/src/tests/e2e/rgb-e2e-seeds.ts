// Seeds for the RGB e2e tests only: made for these tests, hold nothing, signet.
// They are apart from the default e2e seed because the engine fixes a wallet's
// address-reuse setting at creation, in its cloud backup too, and the web
// engine cannot replace a cloud copy made with another setting.
export const RGB_E2E_SEED = 'absurd orbit eternal labor tuition help wasp slot egg april off occur';
export const RGB_E2E_CLOUD_SEED = 'noble coil ticket ugly near gallery void float screen illegal abstract pride';
// Its cloud copy is moved between two installs by rgb-two-installs.spec.ts.
export const RGB_E2E_TWO_INSTALLS_SEED = 'federal twenty rifle simple silk repeat endorse guide general undo rail okay';
