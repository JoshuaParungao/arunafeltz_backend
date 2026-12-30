require("dotenv").config();
const bcrypt = require("bcryptjs");
const prisma = require("../src/config/prisma");
const { getDemoReadOnlyUsernames } = require("../src/utils/demoGuard");

const ALLOWED_DEMO_ROLES = new Set(["BRANCH_OWNER", "ADMIN", "SUPER_OWNER"]);

const seedDemoAccount = async () => {
  const username = String(process.env.DEMO_USERNAME || "demo")
    .trim()
    .toLowerCase();
  const password = String(process.env.DEMO_PASSWORD || "");
  const branchCode = String(process.env.DEMO_BRANCH_CODE || "MAIN")
    .trim()
    .toUpperCase();
  const role = String(process.env.DEMO_ROLE || "BRANCH_OWNER")
    .trim()
    .toUpperCase();

  if (!password || password.length < 8) {
    throw new Error(
      "DEMO_PASSWORD is required and must be at least 8 characters. Example: DEMO_PASSWORD='YourStrongPassword!' node prisma/seedDemoAccount.js"
    );
  }

  if (!ALLOWED_DEMO_ROLES.has(role)) {
    throw new Error(
      `Invalid DEMO_ROLE '${role}'. Allowed values: BRANCH_OWNER, ADMIN, SUPER_OWNER.`
    );
  }

  const demoUsernames = getDemoReadOnlyUsernames();
  if (!demoUsernames.has(username)) {
    throw new Error(
      `Refusing to seed '${username}' because it is not listed in DEMO_READONLY_USERNAMES (current: ${Array.from(demoUsernames).join(", ")}). This prevents creating an editable account by mistake.`
    );
  }

  const existing = await prisma.user.findUnique({
    where: { username },
    select: { id: true, username: true, role: true },
  });

  const branch = await prisma.branch.findUnique({
    where: { code: branchCode },
    select: { id: true, code: true, name: true, status: true },
  });

  if (role !== "SUPER_OWNER" && (!branch || branch.status !== "ACTIVE")) {
    throw new Error(
      `Active branch '${branchCode}' not found. Pass DEMO_BRANCH_CODE with an active branch code.`
    );
  }

  const passwordHash = await bcrypt.hash(password, 10);

  if (existing) {
    await prisma.user.update({
      where: { id: existing.id },
      data: {
        role,
        status: "ACTIVE",
        branchId: role === "SUPER_OWNER" ? null : branch.id,
        passwordHash,
      },
    });
    console.log(
      `Updated view-only demo account '${username}' (role=${role}, branch=${role === "SUPER_OWNER" ? "ALL" : branch.code}).`
    );
  } else {
    await prisma.user.create({
      data: {
        username,
        firstName: "Demo",
        lastName: "Viewer",
        fullName: "Demo Viewer (Read-Only)",
        employeeCode: `DEMO-${username.toUpperCase().slice(0, 12)}`,
        role,
        status: "ACTIVE",
        branchId: role === "SUPER_OWNER" ? null : branch.id,
        passwordHash,
      },
    });
    console.log(
      `Created view-only demo account '${username}' (role=${role}, branch=${role === "SUPER_OWNER" ? "ALL" : branch.code}).`
    );
  }

  console.log("Mode: VIEW-ONLY (all POST/PUT/PATCH/DELETE and /api/backups/* blocked with 403 DEMO_READ_ONLY).");
};

seedDemoAccount()
  .catch((err) => {
    console.error("Seed demo account failed:", err.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
