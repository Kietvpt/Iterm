import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const ALGORITHM = 'aes-256-gcm';
const IV_BYTES = 12;

/**
 * Local AES-256-GCM Secret Vault for encrypting SSH private keys and passwords at rest.
 * Master key is derived from ITERM_VAULT_PASSPHRASE or a locally generated 32-byte key file
 * inside the local data directory (which is gitignored and never transmitted externally).
 */
export class SecretVault {
  private readonly masterKey: Buffer;

  constructor(dataDir: string, passphrase?: string) {
    fs.mkdirSync(dataDir, { recursive: true });
    if (passphrase && passphrase.trim().length > 0) {
      const salt = this.getOrCreateSalt(dataDir);
      this.masterKey = crypto.scryptSync(passphrase, salt, 32);
    } else {
      const keyPath = path.join(dataDir, '.vault.key');
      if (fs.existsSync(keyPath)) {
        const hex = fs.readFileSync(keyPath, 'utf8').trim();
        this.masterKey = Buffer.from(hex, 'hex');
      } else {
        this.masterKey = crypto.randomBytes(32);
        fs.writeFileSync(keyPath, this.masterKey.toString('hex'), { mode: 0o600 });
      }
    }
  }

  private getOrCreateSalt(dataDir: string): Buffer {
    const saltPath = path.join(dataDir, '.vault.salt');
    if (fs.existsSync(saltPath)) {
      return Buffer.from(fs.readFileSync(saltPath, 'utf8').trim(), 'hex');
    }
    const salt = crypto.randomBytes(16);
    fs.writeFileSync(saltPath, salt.toString('hex'), { mode: 0o600 });
    return salt;
  }

  encrypt(plaintext: string): string {
    const iv = crypto.randomBytes(IV_BYTES);
    const cipher = crypto.createCipheriv(ALGORITHM, this.masterKey, iv);
    const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const authTag = cipher.getAuthTag();
    return `${iv.toString('base64')}:${authTag.toString('base64')}:${encrypted.toString('base64')}`;
  }

  decrypt(payload: string): string {
    const parts = payload.split(':');
    if (parts.length !== 3) {
      throw new Error('Invalid encrypted vault payload format');
    }
    const [ivB64, tagB64, dataB64] = parts;
    const iv = Buffer.from(ivB64, 'base64');
    const authTag = Buffer.from(tagB64, 'base64');
    const encrypted = Buffer.from(dataB64, 'base64');
    const decipher = crypto.createDecipheriv(ALGORITHM, this.masterKey, iv);
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
    return decrypted.toString('utf8');
  }
}

/**
 * Redacts sensitive credentials, private keys, tokens, and .env secrets
 * before terminal output is sent to AI Agents or written to Audit Logs.
 */
export class SecretRedactor {
  private static readonly PATTERNS: Array<{ name: string; regex: RegExp; replacement: string }> = [
    {
      name: 'PEM Private Key',
      regex: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
      replacement: '[REDACTED:PRIVATE_KEY]',
    },
    {
      name: 'AWS Access Key',
      regex: /\b(AKIA|ASIA)[0-9A-Z]{16}\b/g,
      replacement: '[REDACTED:AWS_ACCESS_KEY]',
    },
    {
      name: 'GitHub Token',
      regex: /\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_]{20,}\b/g,
      replacement: '[REDACTED:GITHUB_TOKEN]',
    },
    {
      name: 'OpenAI / Anthropic / Generic SK Key',
      regex: /\bsk-[A-Za-z0-9_-]{20,}\b/g,
      replacement: '[REDACTED:API_SECRET_KEY]',
    },
    {
      name: 'Bearer Token',
      regex: /(Authorization\s*:\s*Bearer\s+)[A-Za-z0-9._~+/=-]{12,}/gi,
      replacement: '$1[REDACTED:BEARER_TOKEN]',
    },
    {
      name: 'JWT Token',
      regex: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
      replacement: '[REDACTED:JWT]',
    },
    {
      name: 'Key-Value Secret Assignment',
      regex: /(\b(?:PASSWORD|PASSWD|SECRET|API_KEY|API_SECRET|ACCESS_TOKEN|REFRESH_TOKEN|PRIVATE_KEY|DB_PASS|DATABASE_URL|MYSQL_PWD|PGPASSWORD)\s*[=:]\s*)(?:"[^"\n]*"|'[^'\n]*'|[^\s'"\n]+)/gi,
      replacement: '$1[REDACTED:SECRET]',
    },
    {
      name: 'URL Credentials',
      regex: /((?:postgres|postgresql|mysql|mongodb|redis|amqp|https?):\/\/[^:\s/]+:)([^@\s/]+)(@)/gi,
      replacement: '$1[REDACTED:URL_PASS]$3',
    },
  ];

  static redact(text: string): string {
    if (!text) return text;
    let output = text;
    for (const rule of SecretRedactor.PATTERNS) {
      output = output.replace(rule.regex, rule.replacement);
    }
    return output;
  }
}
