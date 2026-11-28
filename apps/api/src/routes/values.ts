import { ReviewRequest } from "@lomi/contracts";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { AppDeps } from "../app.js";
import { reviewValue } from "../services/values.js";

const IdParams = z.object({ id: z.string().min(1) });

export async function valueRoutes(app: FastifyInstance, { prisma }: AppDeps): Promise<void> {
  app.post("/values/:id/review", async (req) => {
    const { id } = IdParams.parse(req.params);
    return reviewValue(prisma, id, ReviewRequest.parse(req.body));
  });
}
