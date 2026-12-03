import { Router } from "express";
import { RoomRentLimitType } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../db/prisma";
import { requireAuth } from "../middleware/auth";
import { HttpError } from "../middleware/errorHandler";
import { serializeJson } from "../utils/serialize";

export const policiesRouter = Router();

policiesRouter.use(requireAuth);

const createPolicySchema = z.object({
  insurerCode: z.string().min(2).max(50),
  policyNumberMasked: z.string().max(40).optional(),
  sumInsuredRupees: z.number().positive(),
  inceptionDate: z.string().refine((d) => !Number.isNaN(Date.parse(d)), "Invalid inceptionDate"),
  roomRentLimitType: z.nativeEnum(RoomRentLimitType).default(RoomRentLimitType.pct_si),
  roomRentCapRupees: z.number().nonnegative(),
  copayPct: z.number().min(0).max(100).default(0),
  deductibleRupees: z.number().nonnegative().default(0),
  subLimitsJson: z.record(z.unknown()).optional(),
  waitingPeriodsJson: z.record(z.unknown()).optional(),
});

policiesRouter.get("/", async (req, res, next) => {
  try {
    const policies = await prisma.policy.findMany({
      where: { userId: req.user!.userId },
      orderBy: { createdAt: "desc" },
    });
    res.json({ policies: serializeJson(policies) });
  } catch (err) {
    next(err);
  }
});

policiesRouter.post("/", async (req, res, next) => {
  try {
    const body = createPolicySchema.parse(req.body);
    const policy = await prisma.policy.create({
      data: {
        userId: req.user!.userId,
        insurerCode: body.insurerCode.toUpperCase(),
        policyNumberMasked: body.policyNumberMasked ?? null,
        sumInsuredPaise: BigInt(Math.round(body.sumInsuredRupees * 100)),
        inceptionDate: new Date(body.inceptionDate),
        roomRentLimitType: body.roomRentLimitType,
        roomRentCapPaise: BigInt(Math.round(body.roomRentCapRupees * 100)),
        copayPct: body.copayPct,
        deductiblePaise: BigInt(Math.round(body.deductibleRupees * 100)),
        subLimitsJson: (body.subLimitsJson ?? {}) as object,
        waitingPeriodsJson: (body.waitingPeriodsJson ?? {
          initialDays: 30,
          namedAilmentMonths: 24,
          pedMonths: 36,
        }) as object,
      },
    });
    res.status(201).json({ policy: serializeJson(policy) });
  } catch (err) {
    next(err);
  }
});

policiesRouter.delete("/:policyId", async (req, res, next) => {
  try {
    const existing = await prisma.policy.findUnique({ where: { id: req.params.policyId } });
    if (!existing || existing.userId !== req.user!.userId) {
      throw new HttpError(404, "Policy not found");
    }
    await prisma.policy.delete({ where: { id: existing.id } });
    res.status(204).send();
  } catch (err) {
    next(err);
  }
});
