import { z } from "zod";

const email = z.string().trim().pipe(z.email().max(254));

export const registerSchema = z.object({
  email,
  name: z.string().trim().min(1, "Name is required").max(100),
  password: z
    .string()
    .min(8, "Password must be at least 8 characters")
    // bcrypt only reads the first 72 BYTES, so a longer password would be silently cut off.
    // We count bytes, not characters, because emoji and accented letters use several bytes.
    .refine((value) => Buffer.byteLength(value, "utf8") <= 72, "Password is too long"),
});

export const loginSchema = z.object({
  email,
  // No minimum here: a wrong password should get the same generic 401, not a format hint.
  password: z.string().min(1, "Password is required").max(200),
});

export type RegisterInput = z.infer<typeof registerSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
