import { z } from "zod";

// For routes like /students/:id. A malformed id is rejected with a 400 before any
// database query runs.
export const idParamsSchema = z.object({
  id: z.uuid(),
});

export type IdParams = z.infer<typeof idParamsSchema>;
