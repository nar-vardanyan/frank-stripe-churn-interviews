import { hmacHex, timingSafeEqualString } from "./crypto.js";

export async function signOptOut(secret: string, customerId: string): Promise<string> {
  return hmacHex(secret, `opt-out:${customerId}`);
}

export async function optOutTokenMatches(secret: string, customerId: string, token: string): Promise<boolean> {
  const expected = await signOptOut(secret, customerId);
  return timingSafeEqualString(expected, token.toLowerCase());
}

export async function buildOptOutUrl(publicBaseUrl: string, secret: string | null, customerId: string): Promise<string> {
  if (!publicBaseUrl || !secret) return "";
  const token = await signOptOut(secret, customerId);
  const url = new URL("/opt-out", publicBaseUrl.endsWith("/") ? publicBaseUrl : `${publicBaseUrl}/`);
  url.searchParams.set("customer", customerId);
  url.searchParams.set("token", token);
  return url.toString();
}
