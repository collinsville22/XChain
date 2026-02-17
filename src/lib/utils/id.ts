import { nanoid, customAlphabet } from "nanoid";

const alphabet = "23456789abcdefghjkmnpqrstuvwxyz";
const generate = customAlphabet(alphabet, 12);

export function createOrderId(): string {
  return generate();
}

export function createNonce(): string {
  return nanoid(16);
}
