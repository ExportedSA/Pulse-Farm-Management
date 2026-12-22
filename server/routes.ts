import type { Express, Request, Response, NextFunction } from "express";
import { createServer, type Server } from "http";
import { storage } from "./storage";
import { pool, farmDbContext } from "./db";
import { farmDate, returnToVatProblem } from "@shared/withholding";
import passport from "passport";
import { sanitizeUser, sanitizeUsers } from "./auth-utils";
import { requireAuth, optionalAuth, getFarmId, getUserId, requireAnyRole } from "./middleware/auth";
import { getFarmRole } from "./domain/farms";
import { uploadsMiddleware } from "./middleware/serveUploads";
import { contractorGuard, uploadsGuard } from "./middleware/farmAccess";
import { httpLogger, addRequestContext, logError } from "./middleware/logging";
import logger from "./config/logger";
import { initSentry, captureException } from "./config/sentry";
import { apiLimiter, authLimiter, uploadLimiter } from "./middleware/rateLimit";
import corsConfig from "./config/cors";
import helmetConfig from "./config/helmet";
import authRouter from "./routes/auth";
import groupsRouter from "./routes/groups";
import { hardwareRouter } from "./routes/hardware";
import chatRouter from "./routes/chat";
import complianceRouter from "./routes/compliance";
import safetyRouter from "./routes/safety";
import checkInRouter from "./routes/check-in";
import { contractorFormRouter } from "./routes/contractor-form";
import { guestAccessRouter, vetAuthorisationsRouter } from "./routes/guest-access";
import { guestGuard } from "./middleware/guest-access";
import jobsRouter from "./routes/jobs";
import visitorRouter from "./visitor-routes";
import { auditPacksRouter, auditShareRouter } from "./routes/audit-packs";
import { farmPlanRouter } from "./routes/farm-plan";
import { landRouter } from "./routes/land";
import vehicleRouter from "./vehicle-routes";
import mapRouter from "./map-routes";
import rosterRouter from "./routes/roster";
import animalsRouter from "./routes/animals";
import farmEquipmentRouter from "./routes/farmEquipment";
import summaryRouter from "./routes/summary";
import budgetingRouter from "./budgeting-routes";
import weatherRouter from "./weather-routes";
import staffRouter from "./routes/staff";
import contractorsRouter from "./routes/contractors";
import recurringTasksRouter from "./routes/recurring-tasks";
import taskTemplatesRouter from "./routes/task-templates";
import notificationsRouter from "./routes/notifications";
import timeTrackingRouter from "./routes/time-tracking";
import equipmentRouter from "./routes/equipment";
import weightRouter from "./routes/weight";
import tasksRouter from "./routes/tasks";
import timesheetsRouter from "./routes/timesheets";
import vaccinationRouter from "./routes/vaccination";
import healthMonitoringRouter from "./routes/health-monitoring";
import reproductionRouter from "./routes/reproduction";
import veterinaryRouter from "./routes/veterinary";
import healthAnalyticsRouter from "./routes/health-analytics";
import mobileFeaturesRouter from "./routes/mobile-features";
import smartAlertsRouter from "./routes/smart-alerts";
import photosRouter from "./routes/photos";
import voiceNotesRouter from "./routes/voice-notes";
import naitRouter from "./routes/nait";
import bulkOperationsRouter from "./routes/bulk-operations";
import animalTimelineRouter from "./routes/animal-timeline";
import lineageRouter from "./routes/lineage";
import herdReportsRouter from "./routes/herd-reports";
import pastureWalksRouter from "./routes/pasture-walks";
// import rosterRouter from "./routes/roster"; // Duplicate - already imported on line 25
import healthRouter from "./routes/health";
import reportsRouter from "./routes/reports";
import farmsRouter from "./routes/farms";
import billingRouter from "./routes/billing";
import { readOnlyWhenLapsed } from "./middleware/read-only";
import { auditTrail } from "./middleware/audit";
import { requestReceipts } from "./middleware/request-receipts";
import { auditRouter } from "./routes/audit";
import recordsRouter from "./routes/records";
import stockReconRouter from "./routes/stock-recon";
// Performance and cull ranking (build guide X4)
import cowRankingRouter from "./routes/cow-ranking";
// The weekly farm report (build guide X5)
import weeklyReportsRouter from "./routes/weekly-reports";
import { importsRouter as partnerImportsRouter, spreadingRouter, xeroRouter } from "./routes/partners";
// Satellite pasture layer (build guide X2)
import satelliteRouter from "./routes/satellite";
// Pulse's assistant: notes to draft records, questions from the records (build guide X3)
import assistantRouter from "./routes/assistant";
import paddockMapRouter from "./routes/paddock-map";
import healthReportsRouter from "./routes/health-reports";
import farmMapRouter from "./routes/farm-map";
import mobMovesRouter from "./routes/mob-moves";
import animalEventsRouter from "./routes/animal-events";
import { catalogueRouter, applicationsRouter, docketsRouter, restrictionsRouter, activityReportsRouter } from "./routes/applications";
import { tagsRouter, attachmentsRouter, searchRouter } from "./routes/farm-data";
import animalTagsRouter from "./routes/animal-tags";
// Phase overlay routes
import milkRouter from "./milk-routes";
import financialRouter from "./financial-routes";
import { z } from "zod";
import {
  insertUserSchema,
  insertProductSchema,
  insertProductBatchSchema,
  insertConditionSchema,
  insertAnimalSchema,
  insertPastureSchema,
  insertAnimalTreatmentSchema,
  insertReproductionEventSchema,
  insertNaitRecordSchema,
  insertMilkWithholdingSchema,
  insertPastureMovementSchema,
  insertPastureHealthRecordSchema,
  insertBatchLifecycleEventSchema,
  insertAlertSchema,
} from "@shared/schema";

// API paths open without signing in: signing in, health checks, a visitor signing in at the farm
// gate by QR code, and an auditor opening a shared audit pack (read-only, logged; routes/audit-packs.ts)
const PUBLIC_API = [/^\/auth(\/|$)/, /^\/health(\/db)?$/, /^\/visitor\/(qr|signin|signout|checkin)\//, /^\/billing\/webhook$/, /^\/audit-share\//,
  /^\/contractor-form\//];

// The farm a request works in: the one in the user's token, while they're still an active
// member of it. Checked at most once a minute per user and farm.
const membership = new Map<string, { ok: boolean; at: number }>();
async function memberFarm(req: Request): Promise<string | null> {
  const farmId = getFarmId(req);
  const userId = getUserId(req);
  if (!farmId || !userId) return null;
  const key = `${userId}:${farmId}`;
  const cached = membership.get(key);
  if (cached && Date.now() - cached.at < 60_000) return cached.ok ? farmId : null;
  const { rowCount } = await pool.query(
    "SELECT 1 FROM farm_members WHERE farm_id = $1 AND user_id = $2 AND is_active", [farmId, userId]);
  membership.set(key, { ok: !!rowCount, at: Date.now() });
  return rowCount ? farmId : null;
}

export async function registerRoutes(app: Express): Promise<Server> {
  // Initialize Sentry for error tracking
  initSentry();
  
  // Behind a reverse proxy (Railway), take the client's address from X-Forwarded-For so rate
  // limits apply per person. TRUST_PROXY is how many proxies to trust (Railway: 1), or Express's
  // address names (e.g. "loopback"). Never `true`: that trusts any X-Forwarded-For a client sends,
  // so anyone could dodge the sign-in limits by making up an address.
  const trustProxy = process.env.TRUST_PROXY?.trim();
  if (trustProxy && trustProxy !== '0' && trustProxy !== 'false') {
    app.set('trust proxy', /^\d+$/.test(trustProxy) ? Number(trustProxy) : trustProxy === 'true' ? 1 : trustProxy);
    logger.info({ trustProxy: app.get('trust proxy') }, 'Trusting reverse proxy for client addresses');
  }
  
  // Security middleware (must be early)
  app.use(helmetConfig);
  app.use(corsConfig);
  
  // Rate limiting
  app.use("/api", apiLimiter);
  
  // Add request logging middleware
  app.use(httpLogger);
  app.use(addRequestContext);
  
  // Log server startup
  logger.info('Registering application routes');
  
  // ===== AUTHENTICATION ROUTES (Stricter rate limiting) =====
  app.use("/api/auth", authLimiter, authRouter);
  
  // ===== CORE HEALTH CHECKS (No auth middleware) =====
  app.use("/api", healthRouter);

  // ===== UPLOADED FILES (local disk in development, private S3 bucket when S3_BUCKET_NAME is set) =====
  // Signed-in members only: a farm's files are for that farm (see services/fileStorage.ts)
  app.use("/uploads", optionalAuth, farmDbContext(memberFarm), uploadsGuard, uploadsMiddleware);

  // Contractors reach only the jobs shared with them (checked before every other API route)
  app.use("/api", optionalAuth, contractorGuard);

  // Everything else under /api needs a signed-in user, and runs on a connection limited to
  // the user's farm (row-level security), so no route can read or change another farm's rows
  app.use("/api", (req, res, next) => PUBLIC_API.some(p => p.test(req.path)) ? next() : requireAuth(req as any, res, next));
  app.use("/api", farmDbContext(memberFarm));
  // Outside people (vet, accountant...) reach only their area until their end date; every view is logged (P2)
  app.use("/api", guestGuard);
  // A farm whose trial or subscription has ended is read-only (billing)
  app.use("/api", readOnlyWhenLapsed);
  // Every successful change to a farm's data is recorded in its activity log (middleware/audit.ts)
  app.use("/api", auditTrail(memberFarm));
  // A save sent again with the same request id (a phone's offline queue retrying) is done once
  app.use("/api", requestReceipts(memberFarm));

  // ===== PHASE 4: ANIMAL GROUPS =====
  app.use("/api/groups", requireAuth, groupsRouter);

  // ===== HEALTH TRACKING: WEIGHT MANAGEMENT =====
  app.use("/api/weight", requireAuth, weightRouter);

  // ===== VACCINATION & PREVENTIVE HEALTH =====
  app.use("/api/vaccination", requireAuth, vaccinationRouter);

  // ===== HEALTH MONITORING =====
  app.use("/api/health", requireAuth, healthMonitoringRouter);

  // ===== REPRODUCTION MANAGEMENT =====
  app.use("/api/reproduction", requireAuth, reproductionRouter);

  // ===== VETERINARY INTEGRATION =====
  app.use("/api/veterinary", requireAuth, veterinaryRouter);

  // ===== HEALTH ANALYTICS =====
  app.use("/api/analytics/health", requireAuth, healthAnalyticsRouter);

  // ===== REPORTS & PDF GENERATION =====
  app.use("/api/reports", requireAuth);
  app.use(reportsRouter);

  // ===== FARMS & MEMBERSHIP =====
  app.use("/api/farms", requireAuth, farmsRouter);

  // ===== BILLING (the Stripe webhook is open; Stripe signs it) =====
  app.use("/api/billing", billingRouter);

  // ===== ACTIVITY LOG (owner only) =====
  app.use("/api/audit", requireAuth, auditRouter);

  // ===== FARM RECORDS, TAGS, ATTACHMENTS & SEARCH =====
  app.use("/api/records", requireAuth, recordsRouter);
  app.use("/api/stock-recon", requireAuth, stockReconRouter);
  app.use("/api/cow-ranking", requireAuth, cowRankingRouter);
  app.use("/api/weekly-reports", requireAuth, weeklyReportsRouter);
  app.use("/api/partner-imports", requireAuth, partnerImportsRouter);
  app.use("/api/spreading-proofs", requireAuth, spreadingRouter);
  app.use("/api/xero", requireAuth, xeroRouter);
  app.use("/api/satellite", requireAuth, satelliteRouter);
  app.use("/api/assistant", requireAuth, assistantRouter);
  app.use("/api/paddock-map", requireAuth, paddockMapRouter);
  app.use("/api/health-reports", requireAuth, healthReportsRouter);
  app.use("/api/farm-map", requireAuth, farmMapRouter);
  app.use("/api/mob-moves", requireAuth, mobMovesRouter);
  app.use("/api/animal-events", requireAuth, animalEventsRouter);
  app.use("/api/catalogue", requireAuth, catalogueRouter);
  app.use("/api/applications", requireAuth, applicationsRouter);
  app.use("/api/dockets", requireAuth, docketsRouter);
  app.use("/api/restrictions", requireAuth, restrictionsRouter);
  app.use("/api/activity-reports", requireAuth, activityReportsRouter);
  app.use("/api/tags", requireAuth, tagsRouter);
  app.use("/api/attachments", requireAuth, attachmentsRouter);
  app.use("/api/search", requireAuth, searchRouter);

  // ===== ANIMAL TAG MANAGEMENT =====
  app.use(/^\/api\/animals\/(tags\/bulk|[^/]+\/tags|[^/]+\/tag-history)/, requireAuth);
  app.use(animalTagsRouter);

  // ===== PHASE OVERLAY: NAIT CORE =====

  // ===== MOBILE & FIELD FEATURES =====
  app.use("/api/mobile", requireAuth, mobileFeaturesRouter);

  // ===== SMART ALERTS =====
  app.use("/api/alerts", requireAuth, smartAlertsRouter);

  // ===== PHOTO ATTACHMENTS =====
  app.use("/api/photos", uploadLimiter, requireAuth, photosRouter);

  // ===== VOICE NOTES =====
  app.use("/api/voice-notes", uploadLimiter, requireAuth, voiceNotesRouter);

  // ===== NAIT INTEGRATION =====
  app.use("/api/nait", requireAuth, naitRouter);


  // ===== BULK OPERATIONS =====
  app.use("/api/bulk", requireAuth, bulkOperationsRouter);

  // ===== ANIMAL MANAGEMENT =====
  app.use("/api/animals", requireAuth, animalsRouter);

  // ===== EQUIPMENT TRACKING =====
  app.use("/api/farm-equipment", requireAuth, farmEquipmentRouter);

  // ===== DASHBOARD SUMMARY =====
  app.use("/api/summary", requireAuth, summaryRouter);

  // ===== LINEAGE/OFFSPRING =====
  app.use("/api/lineage", requireAuth, lineageRouter);

  // ===== HERD REPORTS =====
  app.use("/api/reports", requireAuth, herdReportsRouter);

  // ===== PASTURE WALKS =====
  app.use("/api/pasture-walks", requireAuth, pastureWalksRouter);

  // ===== HARDWARE MODULE =====
  app.use("/api/hardware", requireAuth, hardwareRouter);

  // ===== CHAT & COMPLIANCE =====
  app.use("/api/chat", requireAuth, chatRouter);
  app.use("/api/compliance", requireAuth, complianceRouter);
  app.use("/api/safety", requireAuth, safetyRouter);
  
  // ===== JOBS =====
  app.use("/api/jobs", requireAuth, jobsRouter);

  // ===== TASKS & TIMESHEETS =====
  app.use("/api/tasks", requireAuth, tasksRouter);
  app.use("/api/timesheets", requireAuth, timesheetsRouter);

  // ===== VISITOR MANAGEMENT (PHASE 1) =====
  // Public visitor routes (no authentication required)
  // Visitor and contractor check-in (build guide S4): public, limited to the farm of the code
  app.use("/api/visitor/checkin", checkInRouter);
  // A contractor filling in their pre-qualification from the emailed link (no sign-in; P1)
  app.use("/api/contractor-form", contractorFormRouter);
  app.use("/api/visitor", visitorRouter);
  
  // Vehicle Registry routes
  app.use("/api/vehicles", requireAuth, vehicleRouter);
  
  
  // Map & Task Pin routes
  app.use("/api/map", requireAuth, mapRouter);
  
  // Financial routes
  app.use("/api/financial", requireAuth, financialRouter);
  
  // Milk Production routes
  app.use("/api/milk", requireAuth, milkRouter);
  
  // Budgeting & Forecasting routes
  app.use("/api/budgeting", requireAuth, budgetingRouter);
  
  // 12-month audit pack and the read-only links shared with auditors (build guide C5)
  app.use("/api/audit-packs", auditPacksRouter);
  app.use("/api/farm-plans", farmPlanRouter);
  app.use("/api/land", landRouter);
  app.use("/api/audit-share", auditShareRouter);

  // Weather Integration routes
  app.use("/api/weather", requireAuth, weatherRouter);
  
  // Staff & Contractor Management routes
  app.use("/api/staff", requireAuth, staffRouter);
  app.use("/api/contractors", requireAuth, contractorsRouter);
  app.use("/api/guest-access", guestAccessRouter);
  app.use("/api/vet-authorisations", vetAuthorisationsRouter);
  app.use("/api/roster", requireAuth, rosterRouter);
  
  // Health & Safety routes
  
  // Recurring Tasks routes
  app.use("/api/recurring-tasks", requireAuth, recurringTasksRouter);
  
  // Task Templates routes
  app.use("/api/task-templates", requireAuth, taskTemplatesRouter);
  
  // Notifications routes
  app.use("/api/notifications", requireAuth, notificationsRouter);
  
  // Public test endpoint for notifications (no auth required)
  app.post("/api/notifications/test", async (req, res) => {
    try {
      const { deliverNotification } = await import('./services/notifications');
      
      // Test notification delivery
      const delivery = await deliverNotification(
        {
          userId: 'demo-user',
          title: 'Test Notification',
          message: 'This is a test notification from the notification system! 🎉',
          type: 'system',
          priority: 'normal',
        },
        {
          emailEnabled: true,
          smsEnabled: true,
        }
      );
      
      res.json({ 
        success: true, 
        delivery,
        message: 'Test notification sent (check console for email/SMS logs)',
      });
    } catch (error) {
      logger.error({ error }, '[NOTIFICATIONS] Test delivery failed');
      res.status(500).json({ 
        success: false, 
        error: 'Test delivery failed',
        message: 'Check server logs for details',
      });
    }
  });
  
  // Time Tracking routes
  app.use("/api/time-tracking", requireAuth, timeTrackingRouter);
  
  // Equipment routes
  app.use("/api/equipment", requireAuth, equipmentRouter);
  
  // Admin visitor routes (authentication required)
  app.use("/api/visitor/admin", requireAuth, visitorRouter);

  // ===== USERS (Protected) =====
  
  // People are listed and managed per farm: a farm sees and changes only its own members
  const farmMemberIds = async (farmId: string) =>
    new Set((await pool.query("SELECT user_id FROM farm_members WHERE farm_id = $1 AND is_active", [farmId])).rows.map((r: any) => r.user_id as string));
  const canManagePeople = async (req: Request) => {
    const role = await getFarmRole(getUserId(req)!, getFarmId(req)!);
    return role === "owner" || role === "manager";
  };

  app.get("/api/users", async (req, res) => {
    try {
      const farmId = getFarmId(req);
      if (!farmId) return res.json([]);
      const members = await farmMemberIds(farmId);
      const users = (await storage.getUsers()).filter(u => members.has(u.id));
      res.json(sanitizeUsers(users));
    } catch (error) {
      console.error("Failed to fetch users:", error);
      res.status(500).json({ error: "Failed to fetch users" });
    }
  });

  app.get("/api/users/:id", async (req, res) => {
    try {
      const farmId = getFarmId(req);
      if (!farmId || !(await farmMemberIds(farmId)).has(req.params.id)) {
        return res.status(404).json({ error: "User not found" });
      }
      const user = await storage.getUser(req.params.id);
      if (!user) {
        return res.status(404).json({ error: "User not found" });
      }
      res.json(sanitizeUser(user));
    } catch (error) {
      console.error("Failed to fetch user:", error);
      res.status(500).json({ error: "Failed to fetch user" });
    }
  });

  // A new person is created as a member of the current farm
  app.post("/api/users", async (req, res) => {
    try {
      const farmId = getFarmId(req);
      if (!farmId || !(await canManagePeople(req))) {
        return res.status(403).json({ error: "Only the farm's owner or a manager can add people" });
      }
      const data = insertUserSchema.parse(req.body);
      const user = await storage.createUser(data);
      const role = ["manager", "worker", "viewer", "contractor"].includes((data as any).role) ? (data as any).role : "worker";
      await pool.query("INSERT INTO farm_members (farm_id, user_id, role) VALUES ($1, $2, $3)", [farmId, user.id, role]);
      storage.createActivityLog({
        userId: getUserId(req) ?? null,
        userName: (req.user as any)?.name || (req.user as any)?.email || "System",
        action: "create",
        resourceType: "user",
        resourceId: user.id,
        details: { name: user.name, email: user.email, role: (user as any).role },
        ipAddress: req.ip,
        userAgent: req.get("user-agent") || null,
      }).catch((err: any) => {
        console.error("Failed to create activity log:", err);
      });
      res.status(201).json(sanitizeUser(user));
    } catch (error: any) {
      if (error.name === 'ZodError') {
        return res.status(400).json({ error: error.message });
      }
      console.error("Failed to create user:", error);
      res.status(500).json({ error: "Failed to create user" });
    }
  });

  app.put("/api/users/:id", async (req, res) => {
    try {
      const farmId = getFarmId(req);
      const self = req.params.id === getUserId(req);
      if (!farmId || !(await farmMemberIds(farmId)).has(req.params.id)) {
        return res.status(404).json({ error: "User not found" });
      }
      if (!self && !(await canManagePeople(req))) {
        return res.status(403).json({ error: "Only the farm's owner or a manager can change other people" });
      }
      const data = insertUserSchema.partial().parse(req.body);
      const user = await storage.updateUser(req.params.id, data);
      if (!user) {
        return res.status(404).json({ error: "User not found" });
      }
      storage.createActivityLog({
        userId: getUserId(req) ?? null,
        userName: (req.user as any)?.name || (req.user as any)?.email || "System",
        action: "update",
        resourceType: "user",
        resourceId: user.id,
        details: { name: user.name, email: user.email, role: (user as any).role },
        ipAddress: req.ip,
        userAgent: req.get("user-agent") || null,
      }).catch((err: any) => {
        console.error("Failed to create activity log:", err);
      });
      res.json(sanitizeUser(user));
    } catch (error: any) {
      if (error.name === 'ZodError') {
        return res.status(400).json({ error: error.message });
      }
      console.error("Failed to update user:", error);
      res.status(500).json({ error: "Failed to update user" });
    }
  });

  // Removing someone takes them off this farm; their account and any other farms stay
  app.delete("/api/users/:id", async (req, res) => {
    try {
      const farmId = getFarmId(req);
      if (!farmId || !(await farmMemberIds(farmId)).has(req.params.id)) {
        return res.status(404).json({ error: "User not found" });
      }
      if (!(await canManagePeople(req))) {
        return res.status(403).json({ error: "Only the farm's owner or a manager can remove people" });
      }
      if (req.params.id === getUserId(req)) {
        return res.status(400).json({ error: "You can't remove yourself from the farm" });
      }
      const existing = await storage.getUser(req.params.id);
      await pool.query("UPDATE farm_members SET is_active = false WHERE farm_id = $1 AND user_id = $2", [farmId, req.params.id]);
      storage.createActivityLog({
        userId: getUserId(req) ?? null,
        userName: (req.user as any)?.name || (req.user as any)?.email || "System",
        action: "delete",
        resourceType: "user",
        resourceId: req.params.id,
        details: { name: existing?.name, email: existing?.email, removedFromFarm: farmId },
        ipAddress: req.ip,
        userAgent: req.get("user-agent") || null,
      }).catch((err: any) => {
        console.error("Failed to create activity log:", err);
      });
      res.status(204).send();
    } catch (error) {
      console.error("Failed to delete user:", error);
      res.status(500).json({ error: "Failed to delete user" });
    }
  });

  // ===== PRODUCTS (MEDICINES) =====

  app.get("/api/products", async (req, res) => {
    try {
      const products = await storage.getProducts();
      res.json(products);
    } catch (error) {
      console.error("Failed to fetch products:", error);
      res.status(500).json({ error: "Failed to fetch products" });
    }
  });

  app.get("/api/products/:id", async (req, res) => {
    try {
      const product = await storage.getProduct(req.params.id);
      if (!product) {
        return res.status(404).json({ error: "Product not found" });
      }
      res.json(product);
    } catch (error) {
      console.error("Failed to fetch product:", error);
      res.status(500).json({ error: "Failed to fetch product" });
    }
  });

  app.get("/api/products/barcode/:barcode", async (req, res) => {
    try {
      const product = await storage.getProductByBarcode(req.params.barcode);
      if (!product) {
        return res.status(404).json({ error: "Product not found" });
      }
      res.json(product);
    } catch (error) {
      console.error("Failed to fetch product by barcode:", error);
      res.status(500).json({ error: "Failed to fetch product" });
    }
  });

  app.post("/api/products", async (req, res) => {
    try {
      const data = insertProductSchema.parse(req.body);
      const product = await storage.createProduct(data);
      res.status(201).json(product);
    } catch (error: any) {
      if (error.name === 'ZodError') {
        return res.status(400).json({ error: error.message });
      }
      console.error("Failed to create product:", error);
      res.status(500).json({ error: "Failed to create product" });
    }
  });

  // Medicines: like spray and fertiliser products, only owners and managers change or remove them
  const productManager = async (req: Request, res: Response, next: NextFunction) => {
    const farmId = getFarmId(req);
    const userId = getUserId(req);
    const role = farmId && userId ? await getFarmRole(userId, farmId) : undefined;
    if (role !== 'owner' && role !== 'manager') {
      return res.status(403).json({ error: "Only owners and managers can change or remove products" });
    }
    next();
  };

  app.put("/api/products/:id", productManager, async (req, res) => {
    try {
      const data = insertProductSchema.partial().parse(req.body);
      const product = await storage.updateProduct(req.params.id, data);
      if (!product) {
        return res.status(404).json({ error: "Product not found" });
      }
      res.json(product);
    } catch (error: any) {
      if (error.name === 'ZodError') {
        return res.status(400).json({ error: error.message });
      }
      console.error("Failed to update product:", error);
      res.status(500).json({ error: "Failed to update product" });
    }
  });

  app.delete("/api/products/:id", productManager, async (req, res) => {
    try {
      const existing = await storage.getProduct(req.params.id);
      if (!existing) {
        return res.status(404).json({ error: "Product not found" });
      }
      await storage.deleteProduct(req.params.id);
      res.status(204).send();
    } catch (error) {
      console.error("Failed to delete product:", error);
      res.status(500).json({ error: "Failed to delete product" });
    }
  });

  app.post("/api/products/:id/adjust-stock", async (req, res) => {
    try {
      const adjustStockSchema = z.object({
        quantity: z.number().int().refine((val) => val !== 0, {
          message: "Quantity must be non-zero"
        })
      });
      
      const parsed = adjustStockSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.errors[0].message });
      }
      
      const product = await storage.adjustProductStock(req.params.id, parsed.data.quantity);
      res.json(product);
    } catch (error: any) {
      console.error("Failed to adjust product stock:", error);
      res.status(500).json({ error: error.message || "Failed to adjust stock" });
    }
  });

  app.post("/api/products/:id/dispose-stock", async (req, res) => {
    try {
      const existingProduct = await storage.getProduct(req.params.id);
      if (!existingProduct) {
        return res.status(404).json({ error: "Product not found" });
      }
      
      // Validate stock has actually expired
      if (existingProduct.stockExpiryDate) {
        const expiryDate = new Date(existingProduct.stockExpiryDate);
        if (isNaN(expiryDate.getTime()) || expiryDate >= new Date()) {
          return res.status(400).json({ error: "Stock has not expired" });
        }
      } else {
        return res.status(400).json({ error: "No expiry date set for this stock" });
      }
      
      const product = await storage.disposeExpiredStock(req.params.id);
      res.json(product);
    } catch (error: any) {
      console.error("Failed to dispose expired stock:", error);
      res.status(500).json({ error: error.message || "Failed to dispose stock" });
    }
  });

  // ===== PRODUCT BATCHES (STOCK/INVENTORY) =====

  app.get("/api/product-batches", async (req, res) => {
    try {
      const openOnly = req.query.openOnly === 'true';
      const batches = await storage.getProductBatches(openOnly);
      res.json(batches);
    } catch (error) {
      console.error("Failed to fetch product batches:", error);
      res.status(500).json({ error: "Failed to fetch product batches" });
    }
  });

  app.get("/api/product-batches/:id", async (req, res) => {
    try {
      const batch = await storage.getProductBatch(req.params.id);
      if (!batch) {
        return res.status(404).json({ error: "Product batch not found" });
      }
      res.json(batch);
    } catch (error) {
      console.error("Failed to fetch product batch:", error);
      res.status(500).json({ error: "Failed to fetch product batch" });
    }
  });

  app.post("/api/product-batches", async (req, res) => {
    try {
      const data = insertProductBatchSchema.parse(req.body);
      const batch = await storage.createProductBatch(data);
      res.status(201).json(batch);
    } catch (error: any) {
      if (error.name === 'ZodError') {
        return res.status(400).json({ error: error.message });
      }
      console.error("Failed to create product batch:", error);
      res.status(500).json({ error: "Failed to create product batch" });
    }
  });

  app.put("/api/product-batches/:id", async (req, res) => {
    try {
      const data = insertProductBatchSchema.partial().parse(req.body);
      
      // Check if batch is being opened (status changing to 'open')
      const previousBatch = await storage.getProductBatch(req.params.id);
      const isOpening = data.status === 'open' && previousBatch?.status !== 'open';
      
      const batch = await storage.updateProductBatch(req.params.id, data);
      if (!batch) {
        return res.status(404).json({ error: "Product batch not found" });
      }
      
      // Auto-create "opened" lifecycle event when batch is opened (fire-and-forget)
      if (isOpening && req.user) {
        const user = req.user as any;
        storage.createBatchLifecycleEvent({
          batchId: batch.id,
          eventType: 'opened',
          userName: user.username || user.name || 'Unknown',
          userId: user.id || null,
          quantity: null,
          relatedTreatmentId: null,
          payload: { 
            productName: batch.productName,
            batchNo: batch.batchNo,
            expiryDate: batch.expiryDate 
          },
        }).catch(err => {
          // Log but don't fail batch update
          console.error("Failed to create batch lifecycle event:", err);
        });
      }
      
      res.json(batch);
    } catch (error: any) {
      if (error.name === 'ZodError') {
        return res.status(400).json({ error: error.message });
      }
      console.error("Failed to update product batch:", error);
      res.status(500).json({ error: "Failed to update product batch" });
    }
  });

  app.delete("/api/product-batches/:id", async (req, res) => {
    try {
      const existing = await storage.getProductBatch(req.params.id);
      if (!existing) {
        return res.status(404).json({ error: "Product batch not found" });
      }
      await storage.deleteProductBatch(req.params.id);
      res.status(204).send();
    } catch (error) {
      console.error("Failed to delete product batch:", error);
      res.status(500).json({ error: "Failed to delete product batch" });
    }
  });

  app.get("/api/product-batches/:id/traceability", async (req, res) => {
    try {
      const traceability = await storage.getBatchTraceability(req.params.id);
      if (!traceability) {
        return res.status(404).json({ error: "Product batch not found" });
      }
      res.json(traceability);
    } catch (error) {
      console.error("Failed to fetch batch traceability:", error);
      res.status(500).json({ error: "Failed to fetch batch traceability" });
    }
  });

  app.get("/api/medicine-compliance/alerts", async (req, res) => {
    try {
      const alerts = await storage.getMedicineComplianceAlerts();
      res.json(alerts);
    } catch (error) {
      console.error("Failed to fetch medicine compliance alerts:", error);
      res.status(500).json({ error: "Failed to fetch medicine compliance alerts" });
    }
  });

  // ===== BATCH LIFECYCLE EVENTS (Phase 6) =====

  app.post("/api/batch-lifecycle-events", async (req, res) => {
    try {
      const data = insertBatchLifecycleEventSchema.parse(req.body);
      const event = await storage.createBatchLifecycleEvent(data);
      res.status(201).json(event);
    } catch (error: any) {
      if (error.name === 'ZodError') {
        return res.status(400).json({ error: error.message });
      }
      console.error("Failed to create batch lifecycle event:", error);
      res.status(500).json({ error: "Failed to create batch lifecycle event" });
    }
  });

  app.get("/api/batch-lifecycle-events/:batchId", async (req, res) => {
    try {
      const events = await storage.getBatchLifecycleEvents(req.params.batchId);
      res.json(events);
    } catch (error) {
      console.error("Failed to fetch batch lifecycle events:", error);
      res.status(500).json({ error: "Failed to fetch batch lifecycle events" });
    }
  });

  app.get("/api/product-batches/:id/usage-history", async (req, res) => {
    try {
      const history = await storage.getBatchUsageHistory(req.params.id);
      if (!history) {
        return res.status(404).json({ error: "Product batch not found" });
      }
      res.json(history);
    } catch (error) {
      console.error("Failed to fetch batch usage history:", error);
      res.status(500).json({ error: "Failed to fetch batch usage history" });
    }
  });

  // ===== CONDITIONS =====

  app.get("/api/conditions", async (req, res) => {
    try {
      const conditions = await storage.getConditions();
      res.json(conditions);
    } catch (error) {
      console.error("Failed to fetch conditions:", error);
      res.status(500).json({ error: "Failed to fetch conditions" });
    }
  });

  app.get("/api/conditions/:id", async (req, res) => {
    try {
      const condition = await storage.getCondition(req.params.id);
      if (!condition) {
        return res.status(404).json({ error: "Condition not found" });
      }
      res.json(condition);
    } catch (error) {
      console.error("Failed to fetch condition:", error);
      res.status(500).json({ error: "Failed to fetch condition" });
    }
  });

  app.post("/api/conditions", async (req, res) => {
    try {
      const data = insertConditionSchema.parse(req.body);
      const condition = await storage.createCondition(data);
      res.status(201).json(condition);
    } catch (error: any) {
      if (error.name === 'ZodError') {
        return res.status(400).json({ error: error.message });
      }
      console.error("Failed to create condition:", error);
      res.status(500).json({ error: "Failed to create condition" });
    }
  });

  app.put("/api/conditions/:id", async (req, res) => {
    try {
      const data = insertConditionSchema.partial().parse(req.body);
      const condition = await storage.updateCondition(req.params.id, data);
      if (!condition) {
        return res.status(404).json({ error: "Condition not found" });
      }
      res.json(condition);
    } catch (error: any) {
      if (error.name === 'ZodError') {
        return res.status(400).json({ error: error.message });
      }
      console.error("Failed to update condition:", error);
      res.status(500).json({ error: "Failed to update condition" });
    }
  });

  app.delete("/api/conditions/:id", async (req, res) => {
    try {
      const existing = await storage.getCondition(req.params.id);
      if (!existing) {
        return res.status(404).json({ error: "Condition not found" });
      }
      await storage.deleteCondition(req.params.id);
      res.status(204).send();
    } catch (error) {
      console.error("Failed to delete condition:", error);
      res.status(500).json({ error: "Failed to delete condition" });
    }
  });

  // POST /api/conditions/import - load a diagnosis list (e.g. MINDA's) into the farm's own list.
  // Rows matched by code, or by name when there's no code, are updated; the rest are added.
  app.post("/api/conditions/import", requireAnyRole(['owner', 'manager', 'admin']), async (req, res) => {
    try {
      const { rows } = z.object({
        rows: z.array(z.object({
          code: z.string().trim().max(20).optional().nullable(),
          name: z.string().trim().min(1, "Every diagnosis needs a name").max(255),
          category: z.string().trim().max(100).optional().nullable(),
          requiresBodyPart: z.boolean().optional(),
          bodyPartType: z.enum(['udder', 'foot']).optional().nullable(),
        })).min(1, "The list is empty").max(2000),
      }).parse(req.body ?? {});
      res.json(await storage.importConditions(rows));
    } catch (error: any) {
      if (error.name === 'ZodError') return res.status(400).json({ error: error.errors?.[0]?.message ?? "That list couldn't be read" });
      console.error("Failed to import conditions:", error);
      res.status(500).json({ error: "Failed to import the diagnosis list" });
    }
  });

  // ===== ANIMALS =====

  app.get("/api/animals", async (req, res) => {
    try {
      const status = req.query.status as string | undefined;
      const animals = await storage.getAnimals(status);
      res.json(animals);
    } catch (error) {
      console.error("Failed to fetch animals:", error);
      res.status(500).json({ error: "Failed to fetch animals" });
    }
  });

  app.get("/api/animals/search", async (req, res) => {
    try {
      const query = req.query.q as string;
      if (!query) {
        return res.status(400).json({ error: "Search query required" });
      }
      const animals = await storage.searchAnimals(query);
      res.json(animals);
    } catch (error) {
      console.error("Failed to search animals:", error);
      res.status(500).json({ error: "Failed to search animals" });
    }
  });

  app.get("/api/animals/:id", async (req, res) => {
    try {
      const animal = await storage.getAnimal(req.params.id);
      if (!animal) {
        return res.status(404).json({ error: "Animal not found" });
      }
      res.json(animal);
    } catch (error) {
      console.error("Failed to fetch animal:", error);
      res.status(500).json({ error: "Failed to fetch animal" });
    }
  });

  app.post("/api/animals", async (req, res) => {
    try {
      const data = insertAnimalSchema.parse(req.body);
      const animal = await storage.createAnimal(data);
      res.status(201).json(animal);
    } catch (error: any) {
      if (error.name === 'ZodError') {
        return res.status(400).json({ error: error.message });
      }
      console.error("Failed to create animal:", error.message || error);
      console.error("Error details:", error.code, error.detail, error.constraint);
      res.status(500).json({ error: "Failed to create animal", detail: error.message });
    }
  });

  app.put("/api/animals/:id", async (req, res) => {
    try {
      const data = insertAnimalSchema.partial().parse(req.body);
      const animal = await storage.updateAnimal(req.params.id, data);
      if (!animal) {
        return res.status(404).json({ error: "Animal not found" });
      }
      res.json(animal);
    } catch (error: any) {
      if (error.name === 'ZodError') {
        return res.status(400).json({ error: error.message });
      }
      console.error("Failed to update animal:", error);
      res.status(500).json({ error: "Failed to update animal" });
    }
  });

  app.delete("/api/animals/:id", async (req, res) => {
    try {
      const existing = await storage.getAnimal(req.params.id);
      if (!existing) {
        return res.status(404).json({ error: "Animal not found" });
      }
      await storage.deleteAnimal(req.params.id);
      res.status(204).send();
    } catch (error) {
      console.error("Failed to delete animal:", error);
      res.status(500).json({ error: "Failed to delete animal" });
    }
  });

  // ===== PASTURES =====

  app.get("/api/pastures", requireAuth, async (req, res) => {
    try {
      // Only the signed-in farm's paddocks
      const farmId = getFarmId(req);
      const pastures = (await storage.getPastures()).filter(p => p.farmId === farmId);
      res.json(pastures);
    } catch (error) {
      console.error("Failed to fetch pastures:", error);
      res.status(500).json({ error: "Failed to fetch pastures" });
    }
  });

  // Paddocks belong to a farm: everyone on it can look and add health readings;
  // owners and managers add, change and remove paddocks
  async function farmPasture(req: any, id: string) {
    if (!z.string().uuid().safeParse(id).success) return undefined;
    const pasture = await storage.getPasture(id);
    return pasture && pasture.farmId === getFarmId(req) && !pasture.deletedAt ? pasture : undefined;
  }
  async function canManagePastures(req: any): Promise<boolean> {
    const role = await getFarmRole(getUserId(req)!, getFarmId(req)!);
    return role === "owner" || role === "manager";
  }
  const pastureFields = (body: unknown) => {
    const { farmId: _farmId, id: _id, deletedAt: _deleted, ...rest } = (body ?? {}) as Record<string, unknown>;
    return rest;
  };

  app.get("/api/pastures/search", requireAuth, async (req, res) => {
    try {
      const query = req.query.q as string;
      if (!query) {
        return res.status(400).json({ error: "Search query required" });
      }
      const farmId = getFarmId(req);
      const pastures = (await storage.searchPastures(query)).filter(p => p.farmId === farmId);
      res.json(pastures);
    } catch (error) {
      console.error("Failed to search pastures:", error);
      res.status(500).json({ error: "Failed to search pastures" });
    }
  });

  app.get("/api/pastures/:id", requireAuth, async (req, res) => {
    try {
      const pasture = await farmPasture(req, req.params.id);
      if (!pasture) {
        return res.status(404).json({ error: "Pasture not found" });
      }
      res.json(pasture);
    } catch (error) {
      console.error("Failed to fetch pasture:", error);
      res.status(500).json({ error: "Failed to fetch pasture" });
    }
  });

  app.post("/api/pastures", requireAuth, async (req, res) => {
    try {
      if (!getFarmId(req)) return res.status(400).json({ error: "Choose a farm first" });
      if (!(await canManagePastures(req))) {
        return res.status(403).json({ error: "Only owners and managers can add paddocks" });
      }
      // Always on the signed-in farm, whatever the request says
      const data = insertPastureSchema.parse({ ...pastureFields(req.body), farmId: getFarmId(req) });
      const pasture = await storage.createPasture(data);
      res.status(201).json(pasture);
    } catch (error: any) {
      if (error.name === 'ZodError') {
        return res.status(400).json({ error: error.message });
      }
      console.error("Failed to create pasture:", error);
      res.status(500).json({ error: "Failed to create pasture" });
    }
  });

  app.put("/api/pastures/:id", requireAuth, async (req, res) => {
    try {
      const existing = await farmPasture(req, req.params.id);
      if (!existing) {
        return res.status(404).json({ error: "Pasture not found" });
      }
      if (!(await canManagePastures(req))) {
        return res.status(403).json({ error: "Only owners and managers can change paddocks" });
      }
      const data = insertPastureSchema.partial().parse(pastureFields(req.body));
      const pasture = await storage.updatePasture(existing.id, data, getUserId(req)); // user for the auto health snapshot
      if (!pasture) {
        return res.status(404).json({ error: "Pasture not found" });
      }
      res.json(pasture);
    } catch (error: any) {
      if (error.name === 'ZodError') {
        return res.status(400).json({ error: error.message });
      }
      console.error("Failed to update pasture:", error);
      res.status(500).json({ error: "Failed to update pasture" });
    }
  });

  app.delete("/api/pastures/:id", requireAuth, async (req, res) => {
    try {
      const existing = await farmPasture(req, req.params.id);
      if (!existing) {
        return res.status(404).json({ error: "Pasture not found" });
      }
      if (!(await canManagePastures(req))) {
        return res.status(403).json({ error: "Only owners and managers can remove paddocks" });
      }
      await storage.deletePasture(existing.id);
      res.status(204).send();
    } catch (error) {
      console.error("Failed to delete pasture:", error);
      res.status(500).json({ error: "Failed to delete pasture" });
    }
  });

  // ===== PASTURE HEALTH RECORDS (Phase 5.3) =====

  app.get("/api/pastures/:id/health-records", requireAuth, async (req, res) => {
    try {
      const pasture = await farmPasture(req, req.params.id);
      if (!pasture) {
        return res.status(404).json({ error: "Pasture not found" });
      }
      const records = await storage.getPastureHealthRecords(pasture.id);
      res.json(records);
    } catch (error) {
      console.error("Failed to fetch pasture health records:", error);
      res.status(500).json({ error: "Failed to fetch health records" });
    }
  });

  app.post("/api/pastures/:id/health-records", requireAuth, async (req, res) => {
    try {
      const pasture = await farmPasture(req, req.params.id);
      if (!pasture) {
        return res.status(404).json({ error: "Pasture not found" });
      }
      const role = await getFarmRole(getUserId(req)!, getFarmId(req)!);
      if (!role || role === "viewer") {
        return res.status(403).json({ error: "Viewers can't add health readings" });
      }
      const data = insertPastureHealthRecordSchema.parse({
        ...req.body,
        pastureId: pasture.id,
        recordedBy: getUserId(req),
      });
      const record = await storage.createPastureHealthRecord(data);
      res.status(201).json(record);
    } catch (error: any) {
      if (error.name === 'ZodError') {
        return res.status(400).json({ error: error.message });
      }
      console.error("Failed to create pasture health record:", error);
      res.status(500).json({ error: "Failed to create health record" });
    }
  });

  // ===== PASTURE MOVEMENTS (Phase 5: Pasture Performance) =====

  app.get("/api/pasture-movements", async (req, res) => {
    try {
      const animalId = req.query.animalId as string | undefined;
      const pastureId = req.query.pastureId as string | undefined;
      const movements = await storage.getPastureMovements(animalId, pastureId);
      res.json(movements);
    } catch (error) {
      console.error("Failed to fetch pasture movements:", error);
      res.status(500).json({ error: "Failed to fetch pasture movements" });
    }
  });

  app.get("/api/pasture-movements/:id", async (req, res) => {
    try {
      const movement = await storage.getPastureMovement(req.params.id);
      if (!movement) {
        return res.status(404).json({ error: "Movement not found" });
      }
      res.json(movement);
    } catch (error) {
      console.error("Failed to fetch pasture movement:", error);
      res.status(500).json({ error: "Failed to fetch pasture movement" });
    }
  });

  app.post("/api/pasture-movements", async (req, res) => {
    try {
      const data = insertPastureMovementSchema.parse(req.body);
      const movement = await storage.createPastureMovement(data);
      res.status(201).json(movement);
    } catch (error: any) {
      if (error.name === 'ZodError') {
        return res.status(400).json({ error: error.message });
      }
      console.error("Failed to create pasture movement:", error);
      res.status(500).json({ error: "Failed to create pasture movement" });
    }
  });

  app.post("/api/pasture-movements/bulk", async (req, res) => {
    try {
      const { animalIds, toPastureId, reason } = req.body;
      // Who moved them: the person signed in (moved_by is their user id, not a name)
      const movedBy = getUserId(req);

      if (!Array.isArray(animalIds) || animalIds.length === 0) {
        return res.status(400).json({ error: "animalIds array is required" });
      }

      if (!toPastureId || !movedBy) {
        return res.status(400).json({ error: "toPastureId is required, and you need to be signed in" });
      }

      // A move made without signal is sent later with the time it was made (never one in the future)
      let movedAt: Date | undefined;
      if (req.body.movedAt != null) {
        movedAt = new Date(req.body.movedAt);
        if (isNaN(movedAt.getTime()) || movedAt.getTime() > Date.now() + 5 * 60_000) {
          return res.status(400).json({ error: "movedAt must be a time that has already happened" });
        }
      }

      const movements = await storage.moveanimalsToPasture(animalIds, toPastureId, movedBy, reason, movedAt);
      res.status(201).json(movements);
    } catch (error: any) {
      console.error("Failed to move animals:", error);
      res.status(500).json({ error: "Failed to move animals" });
    }
  });

  // ===== ALERTS =====
  
  app.get("/api/alerts", async (req, res) => {
    try {
      // Ensure alerts reflect current treatment states
      await storage.recomputeTreatmentAlerts();
      const alerts = await storage.getActiveAlerts();
      res.json(alerts);
    } catch (error) {
      console.error("Failed to fetch alerts:", error);
      res.status(500).json({ error: "Failed to fetch alerts" });
    }
  });

  app.get("/api/alerts/animal/:animalId", async (req, res) => {
    try {
      const alerts = await storage.getAlertsByAnimal(req.params.animalId);
      res.json(alerts);
    } catch (error) {
      console.error("Failed to fetch animal alerts:", error);
      res.status(500).json({ error: "Failed to fetch animal alerts" });
    }
  });

  app.post("/api/alerts", async (req, res) => {
    try {
      const data = insertAlertSchema.parse(req.body);
      const alert = await storage.createAlert(data);
      res.status(201).json(alert);
    } catch (error: any) {
      if (error.name === 'ZodError') {
        return res.status(400).json({ error: error.message });
      }
      console.error("Failed to create alert:", error);
      res.status(500).json({ error: "Failed to create alert" });
    }
  });

  app.put("/api/alerts/:id/dismiss", async (req, res) => {
    try {
      const userId = (req.user as any)?.id || '';
      const alert = await storage.dismissAlert(req.params.id, userId);
      res.json(alert);
    } catch (error) {
      console.error("Failed to dismiss alert:", error);
      res.status(500).json({ error: "Failed to dismiss alert" });
    }
  });

  // ===== USER PREFERENCES (Phase 6A) =====

  // Each person reads and saves only their own preferences
  app.get("/api/user-preferences/:userId", async (req, res) => {
    try {
      if (req.params.userId !== getUserId(req)) return res.status(404).json({ error: "Preferences not found" });
      const preferences = await storage.getUserPreferences(req.params.userId);
      if (!preferences) {
        return res.status(404).json({ error: "Preferences not found" });
      }
      res.json(preferences);
    } catch (error: any) {
      console.error("Failed to fetch user preferences:", error);
      res.status(500).json({ error: "Failed to fetch preferences" });
    }
  });

  app.post("/api/user-preferences", async (req, res) => {
    try {
      const preferences = await storage.upsertUserPreferences({ ...req.body, userId: getUserId(req)! });
      res.json(preferences);
    } catch (error: any) {
      console.error("Failed to save user preferences:", error);
      res.status(400).json({ error: error.message });
    }
  });

  // ===== ANALYTICS (Phase 5.4) =====

  app.get("/api/analytics/treatment-activity", async (req, res) => {
    try {
      const days = parseInt(req.query.days as string) || 30;
      const data = await storage.getAnalyticsTreatmentActivity(days);
      res.json(data);
    } catch (error) {
      console.error("Failed to fetch treatment activity analytics:", error);
      res.status(500).json({ error: "Failed to fetch analytics" });
    }
  });

  app.get("/api/analytics/pasture-health-trends", async (req, res) => {
    try {
      const days = parseInt(req.query.days as string) || 30;
      const data = await storage.getAnalyticsPastureHealthTrends(days);
      res.json(data);
    } catch (error) {
      console.error("Failed to fetch pasture health trends:", error);
      res.status(500).json({ error: "Failed to fetch analytics" });
    }
  });

  app.get("/api/analytics/medicine-usage", async (req, res) => {
    try {
      const days = parseInt(req.query.days as string) || 30;
      const data = await storage.getAnalyticsMedicineUsage(days);
      res.json(data);
    } catch (error) {
      console.error("Failed to fetch medicine usage analytics:", error);
      res.status(500).json({ error: "Failed to fetch analytics" });
    }
  });

  app.get("/api/analytics/animal-movements", async (req, res) => {
    try {
      const days = parseInt(req.query.days as string) || 30;
      const data = await storage.getAnalyticsAnimalMovements(days);
      res.json(data);
    } catch (error) {
      console.error("Failed to fetch animal movement analytics:", error);
      res.status(500).json({ error: "Failed to fetch analytics" });
    }
  });

  app.get("/api/analytics/reproduction-metrics", async (req, res) => {
    try {
      const days = parseInt(req.query.days as string) || 30;
      const data = await storage.getAnalyticsReproductionMetrics(days);
      res.json(data);
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  app.get("/api/analytics/pasture-round-length", async (req, res) => {
    try {
      const data = await storage.getAnalyticsPastureRoundLength();
      res.json(data);
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  app.get("/api/analytics/pasture-growth-estimate", async (req, res) => {
    try {
      const data = await storage.getAnalyticsPastureGrowthEstimate();
      res.json(data);
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  // ===== ANIMAL TREATMENTS =====

  app.get("/api/treatments", async (req, res) => {
    try {
      const status = req.query.status as string | undefined;
      const treatments = await storage.getAnimalTreatments(status);
      res.json(treatments);
    } catch (error) {
      console.error("Failed to fetch treatments:", error);
      res.status(500).json({ error: "Failed to fetch treatments" });
    }
  });

  // GET /api/treatment-withholdings - animals still withheld: milk not yet clear for the vat, or meat
  // not yet clear for slaughter (which can run on after the cow is back in the vat)
  app.get("/api/treatment-withholdings", async (_req, res) => {
    try {
      res.json(await storage.getWithheldTreatments());
    } catch (error) {
      console.error("Failed to fetch withholdings:", error);
      res.status(500).json({ error: "Failed to fetch withholdings" });
    }
  });

  app.get("/api/treatments/:id", async (req, res) => {
    try {
      const treatment = await storage.getAnimalTreatment(req.params.id);
      if (!treatment) {
        return res.status(404).json({ error: "Treatment not found" });
      }
      res.json(treatment);
    } catch (error) {
      console.error("Failed to fetch treatment:", error);
      res.status(500).json({ error: "Failed to fetch treatment" });
    }
  });

  app.get("/api/animals/:animalId/treatments", async (req, res) => {
    try {
      const treatments = await storage.getAnimalTreatmentsByAnimal(req.params.animalId);
      res.json(treatments);
    } catch (error) {
      console.error("Failed to fetch animal treatments:", error);
      res.status(500).json({ error: "Failed to fetch animal treatments" });
    }
  });

  app.post("/api/treatments", async (req, res) => {
    try {
      // Recorded by the signed-in user when the app doesn't say which staff member gave it
      // A treatment recorded without signal brings the id the phone gave it, so a dose given before it
      // sent can name it
      const data = insertAnimalTreatmentSchema.extend({ id: z.string().uuid().optional() })
        .parse({ ...req.body, staffMemberId: req.body?.staffMemberId || getUserId(req) });
      const treatment = await storage.createAnimalTreatment(data);
      
      // Auto-create lifecycle event for batch traceability (fire-and-forget)
      if (treatment.batchId && req.user) {
        const user = req.user as any;
        // Parse dose amount safely - coerce NaN to null for valid audit data
        const parsedDose = treatment.doseAmount ? parseFloat(treatment.doseAmount) : NaN;
        const quantity = !isNaN(parsedDose) ? parsedDose : null;
        
        storage.createBatchLifecycleEvent({
          batchId: treatment.batchId,
          eventType: 'administered',
          userName: user.username || user.name || 'Unknown',
          userId: user.id || null,
          quantity,
          relatedTreatmentId: treatment.id,
          payload: { 
            animalId: treatment.animalId, 
            cowId: treatment.cowId,
            doseUnit: treatment.doseUnit 
          },
        }).catch(err => {
          // Log but don't fail treatment creation
          console.error("Failed to create batch lifecycle event:", err);
        });
      }
      
      res.status(201).json(treatment);
    } catch (error: any) {
      if (error.name === 'ZodError') {
        return res.status(400).json({ error: error.message });
      }
      // A link to another farm's animal, product or vet (the farm guard)
      if (['P0403', '42501'].includes(error.code ?? error.cause?.code)) return res.status(403).json({ error: 'That belongs to another farm' });
      // An id already used (by this treatment, sent before without a request id, or another)
      if ((error.code ?? error.cause?.code) === '23505') return res.status(409).json({ error: 'A treatment with that id is already recorded' });
      console.error("Failed to create treatment:", error);
      res.status(500).json({ error: "Failed to create treatment" });
    }
  });

  app.put("/api/treatments/:id", async (req, res) => {
    try {
      const data = insertAnimalTreatmentSchema.partial().parse(req.body);
      const treatment = await storage.updateAnimalTreatment(req.params.id, data);
      if (!treatment) {
        return res.status(404).json({ error: "Treatment not found" });
      }
      res.json(treatment);
    } catch (error: any) {
      if (error.name === 'ZodError') {
        return res.status(400).json({ error: error.message });
      }
      if (['P0403', '42501'].includes(error.code ?? error.cause?.code)) return res.status(403).json({ error: 'That belongs to another farm' });
      console.error("Failed to update treatment:", error);
      res.status(500).json({ error: "Failed to update treatment" });
    }
  });

  // POST /api/treatments/:id/doses - a dose was given (now, or at the time sent). The server keeps the
  // time of the last dose and works out when the milk can go back in the vat (shared/withholding.ts).
  app.post("/api/treatments/:id/doses", async (req, res) => {
    try {
      const { administeredAt } = z.object({ administeredAt: z.coerce.date().optional() }).parse(req.body ?? {});
      const t = await storage.getAnimalTreatment(req.params.id);
      if (!t) return res.status(404).json({ error: "Treatment not found" });
      if (t.status !== 'active') return res.status(409).json({ error: "This treatment is finished" });
      const given = t.dosesGiven ?? 0;
      const total = Math.max(1, t.totalDoses ?? 1);
      if (given >= total) return res.status(409).json({ error: "All doses have already been given" });
      const at = administeredAt ?? new Date();
      if (at.getTime() > Date.now() + 5 * 60_000) return res.status(400).json({ error: "A dose can't be given in the future" });
      if (t.lastDoseAt && at.getTime() < new Date(t.lastDoseAt).getTime()) {
        return res.status(400).json({ error: "That's before the previous dose" });
      }
      res.json(await storage.updateAnimalTreatment(t.id, { dosesGiven: given + 1, lastDoseAt: at } as any));
    } catch (error: any) {
      if (error.name === 'ZodError') return res.status(400).json({ error: "Enter when the dose was given" });
      console.error("Failed to record dose:", error);
      res.status(500).json({ error: "Failed to record the dose" });
    }
  });

  // POST /api/treatments/:id/return-to-vat - the cow's milk goes back in the vat. Refused while doses
  // are still to give, or before the milk withholding has ended after the last dose.
  app.post("/api/treatments/:id/return-to-vat", async (req, res) => {
    try {
      const { at } = z.object({ at: z.coerce.date().optional() }).parse(req.body ?? {});
      const t = await storage.getAnimalTreatment(req.params.id);
      if (!t) return res.status(404).json({ error: "Treatment not found" });
      if (t.status !== 'active' || t.returnedToVatAt) return res.status(409).json({ error: "This cow is already back in the vat" });
      const when = at ?? new Date();
      const problem = returnToVatProblem(
        { dosesGiven: t.dosesGiven, totalDoses: t.totalDoses, lastDoseAt: t.lastDoseAt, dateTime: t.dateTime, milkWithholdingHours: t.milkWithholdingHours },
        when,
      );
      if (problem) return res.status(409).json({ error: `Not yet: ${problem}` });
      res.json(await storage.updateAnimalTreatment(t.id, { status: 'completed', completedDate: farmDate(when), returnedToVatAt: when } as any));
    } catch (error: any) {
      if (error.name === 'ZodError') return res.status(400).json({ error: "Enter when she went back in the vat" });
      console.error("Failed to return to vat:", error);
      res.status(500).json({ error: "Failed to return the cow to the vat" });
    }
  });

  app.delete("/api/treatments/:id", async (req, res) => {
    try {
      const existing = await storage.getAnimalTreatment(req.params.id);
      if (!existing) {
        return res.status(404).json({ error: "Treatment not found" });
      }
      await storage.deleteAnimalTreatment(req.params.id);
      res.status(204).send();
    } catch (error) {
      console.error("Failed to delete treatment:", error);
      res.status(500).json({ error: "Failed to delete treatment" });
    }
  });

  // Get treatment events (audit trail)
  app.get("/api/treatments/:id/events", async (req, res) => {
    try {
      const events = await storage.getTreatmentEvents(req.params.id);
      res.json(events);
    } catch (error) {
      console.error("Failed to fetch treatment events:", error);
      res.status(500).json({ error: "Failed to fetch treatment events" });
    }
  });

  // ===== REPRODUCTION EVENTS =====

  app.get("/api/reproduction-events", async (req, res) => {
    try {
      const animalId = req.query.animalId as string | undefined;
      const events = await storage.getReproductionEvents(animalId);
      res.json(events);
    } catch (error) {
      console.error("Failed to fetch reproduction events:", error);
      res.status(500).json({ error: "Failed to fetch reproduction events" });
    }
  });

  app.get("/api/reproduction-events/:id", async (req, res) => {
    try {
      const event = await storage.getReproductionEvent(req.params.id);
      if (!event) {
        return res.status(404).json({ error: "Reproduction event not found" });
      }
      res.json(event);
    } catch (error) {
      console.error("Failed to fetch reproduction event:", error);
      res.status(500).json({ error: "Failed to fetch reproduction event" });
    }
  });

  app.post("/api/reproduction-events", async (req, res) => {
    try {
      const data = insertReproductionEventSchema.parse(req.body);
      const event = await storage.createReproductionEvent(data);
      res.status(201).json(event);
    } catch (error: any) {
      if (error.name === 'ZodError') {
        return res.status(400).json({ error: error.message });
      }
      console.error("Failed to create reproduction event:", error);
      res.status(500).json({ error: "Failed to create reproduction event" });
    }
  });

  app.put("/api/reproduction-events/:id", async (req, res) => {
    try {
      const data = insertReproductionEventSchema.partial().parse(req.body);
      const event = await storage.updateReproductionEvent(req.params.id, data);
      if (!event) {
        return res.status(404).json({ error: "Reproduction event not found" });
      }
      res.json(event);
    } catch (error: any) {
      if (error.name === 'ZodError') {
        return res.status(400).json({ error: error.message });
      }
      console.error("Failed to update reproduction event:", error);
      res.status(500).json({ error: "Failed to update reproduction event" });
    }
  });

  app.delete("/api/reproduction-events/:id", async (req, res) => {
    try {
      const existing = await storage.getReproductionEvent(req.params.id);
      if (!existing) {
        return res.status(404).json({ error: "Reproduction event not found" });
      }
      await storage.deleteReproductionEvent(req.params.id);
      res.status(204).send();
    } catch (error) {
      console.error("Failed to delete reproduction event:", error);
      res.status(500).json({ error: "Failed to delete reproduction event" });
    }
  });

  // ===== MILK WITHHOLDINGS =====

  app.get("/api/milk-withholdings/active", async (req, res) => {
    try {
      const withholdings = await storage.getActiveMilkWithholdings();
      res.json(withholdings);
    } catch (error) {
      console.error("Failed to fetch active milk withholdings:", error);
      res.status(500).json({ error: "Failed to fetch active milk withholdings" });
    }
  });

  app.get("/api/animals/:animalId/milk-withholdings", async (req, res) => {
    try {
      const withholdings = await storage.getMilkWithholdingsByAnimal(req.params.animalId);
      res.json(withholdings);
    } catch (error) {
      console.error("Failed to fetch milk withholdings:", error);
      res.status(500).json({ error: "Failed to fetch milk withholdings" });
    }
  });

  app.post("/api/milk-withholdings", async (req, res) => {
    try {
      const data = insertMilkWithholdingSchema.parse(req.body);
      const withholding = await storage.createMilkWithholding(data);
      res.status(201).json(withholding);
    } catch (error: any) {
      if (error.name === 'ZodError') {
        return res.status(400).json({ error: error.message });
      }
      console.error("Failed to create milk withholding:", error);
      res.status(500).json({ error: "Failed to create milk withholding" });
    }
  });

  app.post("/api/milk-withholdings/:id/close", async (req, res) => {
    try {
      const withholding = await storage.closeMilkWithholding(req.params.id);
      if (!withholding) {
        return res.status(404).json({ error: "Milk withholding not found" });
      }
      res.json(withholding);
    } catch (error) {
      console.error("Failed to close milk withholding:", error);
      res.status(500).json({ error: "Failed to close milk withholding" });
    }
  });

  // ===== NAIT RECORDS =====

  app.get("/api/nait-records", async (req, res) => {
    try {
      const records = await storage.getNaitRecords();
      res.json(records);
    } catch (error) {
      console.error("Failed to fetch NAIT records:", error);
      res.status(500).json({ error: "Failed to fetch NAIT records" });
    }
  });

  app.get("/api/animals/:animalId/nait-record", async (req, res) => {
    try {
      const record = await storage.getNaitRecordByAnimal(req.params.animalId);
      if (!record) {
        return res.status(404).json({ error: "NAIT record not found" });
      }
      res.json(record);
    } catch (error) {
      console.error("Failed to fetch NAIT record:", error);
      res.status(500).json({ error: "Failed to fetch NAIT record" });
    }
  });

  app.post("/api/nait-records", async (req, res) => {
    try {
      const data = insertNaitRecordSchema.parse(req.body);
      const record = await storage.createNaitRecord(data);
      res.status(201).json(record);
    } catch (error: any) {
      if (error.name === 'ZodError') {
        return res.status(400).json({ error: error.message });
      }
      console.error("Failed to create NAIT record:", error);
      res.status(500).json({ error: "Failed to create NAIT record" });
    }
  });

  app.put("/api/nait-records/:id", async (req, res) => {
    try {
      const data = insertNaitRecordSchema.partial().parse(req.body);
      const record = await storage.updateNaitRecord(req.params.id, data);
      if (!record) {
        return res.status(404).json({ error: "NAIT record not found" });
      }
      res.json(record);
    } catch (error: any) {
      if (error.name === 'ZodError') {
        return res.status(400).json({ error: error.message });
      }
      console.error("Failed to update NAIT record:", error);
      res.status(500).json({ error: "Failed to update NAIT record" });
    }
  });

  // ===== SETTINGS =====

  app.get("/api/settings/:key", async (req, res) => {
    try {
      const value = await storage.getSetting(req.params.key);
      if (value === undefined) {
        return res.status(404).json({ error: "Setting not found" });
      }
      res.json({ key: req.params.key, value });
    } catch (error) {
      console.error("Failed to fetch setting:", error);
      res.status(500).json({ error: "Failed to fetch setting" });
    }
  });

  app.put("/api/settings/:key", async (req, res) => {
    try {
      const { value } = req.body;
      if (value === undefined) {
        return res.status(400).json({ error: "Value is required" });
      }
      await storage.setSetting(req.params.key, value);
      res.json({ key: req.params.key, value });
    } catch (error) {
      console.error("Failed to update setting:", error);
      res.status(500).json({ error: "Failed to update setting" });
    }
  });

  // Any other /api address doesn't exist (rather than falling through to the web app)
  app.use("/api", (_req, res) => res.status(404).json({ error: "Not found" }));

  // ===== GLOBAL ERROR HANDLING =====
  
  // Log errors using our logging middleware
  app.use(logError);
  
  // Sentry error handler (must be before the final error handler)
  if (process.env.SENTRY_DSN) {
    const { Sentry } = await import('./config/sentry');
    app.use(Sentry.Handlers.errorHandler());
  }
  
  // Final error handler
  app.use((err: Error, req: Request, res: Response, next: NextFunction) => {
    // Log the error
    if (req.log) {
      req.log.error({ err }, 'Unhandled error');
    } else {
      logger.error({ err, url: req.url, method: req.method }, 'Unhandled error');
    }
    
    // Send to Sentry if configured
    captureException(err, {
      url: req.url,
      method: req.method,
      body: req.body,
      params: req.params,
      query: req.query,
      userId: (req as any).user?.id,
    });
    
    // The database refused a row from, or a link to, another farm (row-level security / farm guard)
    const code = (err as any)?.code;
    if (code === 'P0403' || code === '42501') {
      return res.status(403).json({ error: 'That belongs to another farm' });
    }

    // A file refused on the way in (wrong type, too big, too many): the save is wrong, not the server,
    // so the offline queue flags it for the person instead of retrying it for ever
    if ((err as any)?.name === 'MulterError') {
      return res.status((err as any).code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({ error: err.message });
    }
    if (/^Invalid file type/.test(err?.message ?? '')) return res.status(415).json({ error: err.message });

    // Don't expose error details in production
    const isDevelopment = process.env.NODE_ENV !== 'production';

    res.status(500).json({
      error: isDevelopment ? err.message : 'Internal Server Error',
      ...(isDevelopment && { stack: err.stack }),
    });
  });
  
  // Handle unhandled promise rejections
  process.on('unhandledRejection', (reason: any, promise: Promise<any>) => {
    logger.error({ reason, promise }, 'Unhandled promise rejection');
    captureException(new Error(`Unhandled promise rejection: ${reason}`), {
      type: 'unhandledRejection',
      reason: String(reason),
    });
  });
  
  // Handle uncaught exceptions
  process.on('uncaughtException', (error: Error) => {
    logger.error({ error }, 'Uncaught exception');
    captureException(error, { type: 'uncaughtException' });
    
    // Graceful shutdown
    logger.info('Shutting down due to uncaught exception');
    process.exit(1);
  });

  const httpServer = createServer(app);

  return httpServer;
}
