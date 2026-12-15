import { networkInterfaces } from "node:os";

/** Off unless the app is started with `npm run start:network`: then phones on the same network can open it, over unencrypted HTTP. */
export const onNetwork = () => process.env.ECO_PAIE_NETWORK === "1";
export const networkAddresses = () => Object.values(networkInterfaces()).flat().filter((i) => i && !i.internal && i.family === "IPv4" && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(i.address)).map((i) => i!.address);
