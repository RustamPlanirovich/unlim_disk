import fs from "fs";
import path from "path";
import crypto from "crypto";

const DATA_DIR = path.join(process.cwd(), "data");
const TOKENS_FILE = path.join(DATA_DIR, "share-tokens.json");

export interface ShareToken {
  token: string;
  folderPath: string;
  groupId: string;
  expiresAt: number; // unix ms
  createdAt: number;
}

function readTokens(): ShareToken[] {
  try {
    if (fs.existsSync(TOKENS_FILE)) {
      return JSON.parse(fs.readFileSync(TOKENS_FILE, "utf-8"));
    }
  } catch {}
  return [];
}

function writeTokens(tokens: ShareToken[]): void {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = TOKENS_FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(tokens, null, 2), "utf-8");
  fs.renameSync(tmp, TOKENS_FILE);
}

export function createShareToken(folderPath: string, groupId: string, ttlMs: number): ShareToken {
  const tokens = readTokens().filter(t => t.expiresAt > Date.now());
  const token: ShareToken = {
    token: crypto.randomBytes(24).toString("hex"),
    folderPath,
    groupId,
    expiresAt: Date.now() + ttlMs,
    createdAt: Date.now(),
  };
  tokens.push(token);
  writeTokens(tokens);
  return token;
}

export function validateShareToken(token: string): ShareToken | null {
  const tokens = readTokens();
  const found = tokens.find(t => t.token === token);
  if (!found) return null;
  if (found.expiresAt < Date.now()) return null;
  return found;
}

export function revokeShareToken(token: string): void {
  const tokens = readTokens().filter(t => t.token !== token);
  writeTokens(tokens);
}
