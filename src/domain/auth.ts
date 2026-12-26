import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { z } from 'zod';
import type { Db } from '../db/index.js';
import { expandAllergen } from './guardrails.js';
import { AppError, DIETS, type User } from './types.js';

const scryptAsync = promisify(scrypt) as (p: string, s: Buffer, n: number) => Promise<Buffer>;
export const newId = (prefix: string) => `${prefix}_${randomBytes(12).toString('base64url')}`;
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

const USER_COLUMNS = 'u.id, u.email, u.name, u.diet, u.allergens, u.city, u.address, u.lat, u.lng, u.budget';

export const profileSchema = z.object({
  name: z.string().trim().min(1).max(60),
  diet: z.enum(DIETS),
  allergens: z.array(z.string().trim().min(1).max(30)).max(12).default([]),
  city: z.string().trim().min(1),
  address: z.string().trim().max(200).default(''),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
  budget: z.number().int().positive().max(100000).default(500),
});
export type ProfileInput = z.input<typeof profileSchema>;

async function resolveProfile(db: Db, input: ProfileInput) {
  const p = profileSchema.parse(input);
  const [city] = await db.query<{ city: string; lat: number; lng: number }>(
    'SELECT city, avg(lat)::float8 AS lat, avg(lng)::float8 AS lng FROM restaurants WHERE lower(city) = lower($1) GROUP BY city',
    [p.city === 'Bangalore' ? 'Bengaluru' : p.city],
  );
  if (!city) throw new AppError('CITY_NOT_SERVED', `Twiggy does not deliver in ${p.city}`);
  return {
    ...p,
    city: city.city,
    allergens: [...new Set(p.allergens.flatMap(expandAllergen))],
    address: p.address || `${city.city} city centre`,
    lat: p.lat ?? city.lat,
    lng: p.lng ?? city.lng,
  };
}

async function insertUser(db: Db, input: ProfileInput, email: string | null, passwordHash: string | null) {
  const p = await resolveProfile(db, input);
  const id = newId('usr');
  await db.query(
    `INSERT INTO users (id,email,password_hash,name,diet,allergens,city,address,lat,lng,budget)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [id, email, passwordHash, p.name, p.diet, JSON.stringify(p.allergens), p.city, p.address, p.lat, p.lng, p.budget],
  );
  return id;
}

export async function issueToken(db: Db, userId: string, days = 30): Promise<string> {
  const token = `twg_${randomBytes(32).toString('base64url')}`;
  await db.query(`INSERT INTO tokens (token_hash, user_id, expires_at) VALUES ($1,$2, now() + make_interval(days => $3))`, [
    sha(token), userId, days,
  ]);
  return token;
}

export async function userForToken(db: Db, token: string): Promise<User | null> {
  const [user] = await db.query<User>(
    `SELECT ${USER_COLUMNS} FROM tokens t JOIN users u ON u.id = t.user_id WHERE t.token_hash = $1 AND t.expires_at > now()`,
    [sha(token)],
  );
  return user ?? null;
}

export async function revokeToken(db: Db, token: string) {
  await db.query('DELETE FROM tokens WHERE token_hash = $1', [sha(token)]);
}

export async function signup(db: Db, email: string, password: string, profile: ProfileInput) {
  const mail = z.email().parse(email.trim().toLowerCase());
  if (password.length < 8) throw new AppError('WEAK_PASSWORD', 'Password must be at least 8 characters');
  const [taken] = await db.query('SELECT 1 FROM users WHERE email = $1', [mail]);
  if (taken) throw new AppError('EMAIL_TAKEN', 'An account with this email already exists', 409);
  const salt = randomBytes(16);
  const hash = `${salt.toString('hex')}:${(await scryptAsync(password, salt, 64)).toString('hex')}`;
  return issueToken(db, await insertUser(db, profile, mail, hash));
}

export async function login(db: Db, email: string, password: string) {
  const [row] = await db.query<{ id: string; password_hash: string }>(
    'SELECT id, password_hash FROM users WHERE email = $1',
    [email.trim().toLowerCase()],
  );
  const [salt, hash] = row?.password_hash.split(':') ?? ['00', '00'.repeat(64)];
  const given = await scryptAsync(password, Buffer.from(salt, 'hex'), 64);
  if (!timingSafeEqual(given, Buffer.from(hash, 'hex')) || !row) {
    throw new AppError('BAD_CREDENTIALS', 'Wrong email or password', 401);
  }
  return issueToken(db, row.id);
}

export async function updateProfile(db: Db, userId: string, input: ProfileInput) {
  const p = await resolveProfile(db, input);
  await db.query(
    'UPDATE users SET name=$2, diet=$3, allergens=$4, city=$5, address=$6, lat=$7, lng=$8, budget=$9 WHERE id=$1',
    [userId, p.name, p.diet, JSON.stringify(p.allergens), p.city, p.address, p.lat, p.lng, p.budget],
  );
}

/** A fresh user with the given profile, for automated tests (the brief's required contract). */
export async function createEvalUser(db: Db, input: Partial<ProfileInput>) {
  // A null field means "not given": fall back to the default instead of rejecting the profile.
  const given = Object.fromEntries(Object.entries(input).filter(([, v]) => v !== null));
  const id = await insertUser(db, { name: 'Eval user', ...given } as ProfileInput, null, null);
  return issueToken(db, id, 2);
}
