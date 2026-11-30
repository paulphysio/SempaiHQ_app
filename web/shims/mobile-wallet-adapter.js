// Web build: Mobile Wallet Adapter is for Android phones only (services/mobileWallet checks first).
export async function transact() {
  throw new Error('Wallet apps can be connected from the Android app');
}
