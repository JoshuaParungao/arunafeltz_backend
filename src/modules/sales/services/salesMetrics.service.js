const prisma = require("../../../config/prisma");

const OWNER_ADMIN_ROLES = new Set(["SUPER_OWNER", "BRANCH_OWNER", "ADMIN"]);
const BATCH_SIZE = 500;

const isSuperOwner = (actor) => actor && actor.role === "SUPER_OWNER";

const resolveBranchFilterForRead = (actor, requestedBranchId) => {
  if (isSuperOwner(actor)) {
    return requestedBranchId || undefined;
  }
  if (!actor?.branchId) {
    const error = new Error("BRANCH_REQUIRED");
    error.statusCode = 400;
    throw error;
  }
  return actor.branchId;
};

const isServicePartLine = (line) => {
  if (!line) return false;
  if (line.type === "PART" || line.type === "SERVICE_PART" || Boolean(line.servicePartId)) {
    return true;
  }

  const desc = String(
    line.description || line.itemName || line.itemNameSnapshot || ""
  ).toLowerCase();

  if (desc.includes("[jo #") && (desc.includes("part") || desc.includes("piyesa"))) {
    return true;
  }

  if (line.warrantyDuration === "REPLACEMENT PART") {
    return true;
  }

  if (!line.itemId) {
    if (
      desc.includes("part") ||
      desc.includes("piyesa") ||
      desc.includes("replacement") ||
      desc.includes("lcd screen") ||
      desc.includes("screen panel") ||
      desc.includes("dc jack") ||
      desc.includes("charging port") ||
      desc.includes("power ic") ||
      desc.includes("ic chip") ||
      desc.includes("battery replacement") ||
      desc.includes("keyboard replacement") ||
      desc.includes("thermal paste") ||
      desc.includes("thermal pad") ||
      desc.includes("flex cable") ||
      desc.includes("hinge replacement") ||
      desc.includes("caddy") ||
      desc.includes("cmos battery")
    ) {
      return true;
    }
  }

  return false;
};

const isServiceLaborLine = (line) => {
  if (!line) return false;
  if (isServicePartLine(line)) return false;
  if (line.isService || line.type === "SERVICE") return true;
  const desc = String(
    line.description || line.itemName || line.itemNameSnapshot || ""
  ).toLowerCase();
  return (
    !line.itemId ||
    desc.includes("service") ||
    desc.includes("labor") ||
    desc.includes("repair") ||
    desc.includes("cleaning") ||
    desc.includes("format") ||
    desc.includes("diagnos") ||
    desc.includes("checkup") ||
    desc.startsWith("[jo #")
  );
};

const isOnlinePaymentMethod = (method, remarks = "", ref = "") => {
  const m = String(method || "").toUpperCase();
  if (m === "GCASH" || m === "MAYA" || m === "PAYMAYA" || m === "BANK_TRANSFER") {
    return true;
  }
  const text = `${method || ""} ${remarks || ""} ${ref || ""}`.toLowerCase();
  return (
    text.includes("gcash") ||
    text.includes("maya") ||
    text.includes("paymaya") ||
    text.includes("bank") ||
    text.includes("transfer") ||
    text.includes("online") ||
    text.includes("qr") ||
    text.includes("bdo") ||
    text.includes("bpi") ||
    text.includes("metrobank") ||
    text.includes("unionbank") ||
    text.includes("chinabank") ||
    text.includes("rcbc") ||
    text.includes("security bank") ||
    text.includes("landbank")
  );
};

const isOnlineSale = (sale) => {
  if (!sale) return false;
  if (isOnlinePaymentMethod(sale.paymentMethod, sale.remarks)) return true;
  if (Array.isArray(sale.payments) && sale.payments.length > 0) {
    return sale.payments.some((p) =>
      isOnlinePaymentMethod(p.paymentMethod, p.remarks, p.referenceNo)
    );
  }
  return false;
};

const isChequeSale = (sale) => {
  if (!sale) return false;
  if (String(sale.paymentMethod || "").toUpperCase() === "CHEQUE") return true;
  if (Array.isArray(sale.payments) && sale.payments.length > 0) {
    return sale.payments.some(
      (p) => String(p.paymentMethod || "").toUpperCase() === "CHEQUE"
    );
  }
  return false;
};

const hasCashPayment = (sale) => {
  if (!sale) return false;
  if (Array.isArray(sale.payments) && sale.payments.length > 0) {
    return sale.payments.some((p) => {
      const m = String(p.paymentMethod || "").toUpperCase();
      const rem = String(p.remarks || "").toLowerCase();
      const ref = String(p.referenceNo || "").toLowerCase();
      if (m === "CASH") return true;
      return (
        !isOnlinePaymentMethod(m, rem, ref) &&
        m !== "CREDIT_CARD" &&
        m !== "DEBIT_CARD" &&
        m !== "CHEQUE" &&
        m !== "CARD"
      );
    });
  }
  const m = String(sale.paymentMethod || "").toUpperCase();
  if (m === "CASH") return true;
  return (
    !isOnlineSale(sale) &&
    !isChequeSale(sale) &&
    !sale.creditAccount &&
    Number(sale.amountPaid || 0) > 0
  );
};

const normalizeCreditAccountForMetrics = (creditAccount, sale) => {
  if (!creditAccount) return null;
  const normalized = { ...creditAccount };
  const rawBasis = Number(normalized.termBasis || 0);
  const basis = rawBasis > 0 && rawBasis < 1 ? rawBasis : 1;
  const cashTotal =
    Math.round(
      Number(
        normalized.cashPromoTotalAmount ||
          normalized.sourceTotalAmountSnapshot ||
          sale.grandTotal ||
          0
      ) * 100
    ) / 100;
  const regularAmount =
    Math.round(Number(normalized.regularPriceTotalAmount || 0) * 100) / 100;

  if (
    basis < 1 &&
    cashTotal > 0 &&
    (regularAmount <= cashTotal || Math.abs(regularAmount - cashTotal) < 1)
  ) {
    const computedRegular = Math.round((cashTotal / basis) * 100) / 100;
    const dp =
      Math.round(Number(normalized.downpaymentAmount || sale.amountPaid || 0) * 100) /
      100;
    const collected = Math.round(Number(normalized.totalCollected || 0) * 100) / 100;
    const computedBalance = Math.max(
      0,
      Math.round((computedRegular - dp - collected) * 100) / 100
    );
    normalized.termBasis = basis.toFixed(4);
    normalized.regularPriceTotalAmount = computedRegular.toFixed(2);
    normalized.balanceAmount = computedBalance.toFixed(2);
    normalized.remainingBalance = computedBalance.toFixed(2);
  }

  return normalized;
};

const getSaleRefundBreakdown = (sale, creditAccount) => {
  const isFullyRefunded = sale?.status === "REFUNDED";
  const completedReturns = (sale?.returnRequests || []).filter(
    (request) => !request?.status || request.status === "COMPLETED"
  );
  const returnedQtyByItemId = new Map();
  const returnedAmtByItemId = new Map();
  let recordedRefundTotal = 0;
  let refundCash = 0;
  let refundGcash = 0;
  let refundBankTransfer = 0;
  let refundCard = 0;

  completedReturns.forEach((request) => {
    const reqAmount = Number(request.totalRefundAmount || 0);
    recordedRefundTotal += reqAmount;
    const method = String(request.refundMethod || "").toUpperCase();
    if (method === "CASH") refundCash += reqAmount;
    else if (method === "GCASH") refundGcash += reqAmount;
    else if (method === "BANK_TRANSFER") refundBankTransfer += reqAmount;
    else if (method === "CARD") refundCard += reqAmount;

    (request.items || []).forEach((returnItem) => {
      if (!returnItem.saleItemId) return;
      returnedQtyByItemId.set(
        returnItem.saleItemId,
        (returnedQtyByItemId.get(returnItem.saleItemId) || 0) +
          Number(returnItem.quantity || 0)
      );
      returnedAmtByItemId.set(
        returnItem.saleItemId,
        (returnedAmtByItemId.get(returnItem.saleItemId) || 0) +
          Number(returnItem.lineRefundAmount || 0)
      );
    });
  });

  const fallbackFullTotal = Number(
    creditAccount?.regularPriceTotalAmount || sale?.grandTotal || 0
  );
  const totalRefundAmount =
    isFullyRefunded && recordedRefundTotal <= 0
      ? fallbackFullTotal
      : recordedRefundTotal;

  return {
    isFullyRefunded,
    totalRefundAmount,
    returnedQtyByItemId,
    returnedAmtByItemId,
    refundCash,
    refundGcash,
    refundBankTransfer,
    refundCard,
    refundOnline: refundGcash + refundBankTransfer + refundCard,
  };
};

const getNetLineMetrics = (line, refundInfo) => {
  const origQty = Number(line?.quantity || 1);
  const returnedQty = Math.min(
    Math.max(refundInfo?.returnedQtyByItemId?.get(line?.id) || 0, 0),
    origQty
  );
  const netQty = Math.max(origQty - returnedQty, 0);
  const origLineTotal = Number(
    line?.lineTotal || Number(line?.unitPrice || 0) * origQty || 0
  );
  const returnedAmt = refundInfo?.returnedAmtByItemId?.get(line?.id) || 0;
  const netLineTotal =
    netQty <= 0 && returnedQty > 0
      ? 0
      : returnedAmt > 0
        ? Math.max(origLineTotal - returnedAmt, 0)
        : origQty > 0
          ? (origLineTotal * netQty) / origQty
          : 0;

  return {
    origQty,
    returnedQty,
    netQty,
    origLineTotal,
    netLineTotal,
  };
};

const parseBooleanFlag = (value, defaultValue = true) => {
  if (value === undefined || value === null || value === "") return defaultValue;
  if (value === true || value === "true" || value === "1") return true;
  if (value === false || value === "false" || value === "0") return false;
  return defaultValue;
};

const parseCsvSet = (raw) => {
  if (!raw || typeof raw !== "string") return null;
  const values = raw
    .split(",")
    .map((v) => v.trim().toLowerCase())
    .filter(Boolean);
  return values.length > 0 ? new Set(values) : null;
};

const buildSalesWhereClause = (actor, query = {}) => {
  const branchId = resolveBranchFilterForRead(actor, query.branchId);
  const where = {
    isTestExcluded: false,
  };

  if (branchId) where.branchId = branchId;
  if (query.status) where.status = query.status;
  if (query.paymentStatus) where.paymentStatus = query.paymentStatus;
  if (query.customerId) where.customerId = query.customerId;
  if (query.cashierId) where.cashierId = query.cashierId;

  const rawPriceTier = query.priceTier || query.priceTiers;
  let selectedPriceTiers = [];
  if (rawPriceTier !== undefined && rawPriceTier !== null && rawPriceTier !== "") {
    const tiers = String(rawPriceTier)
      .split(",")
      .map((t) => Number(t.trim()))
      .filter((n) => Number.isInteger(n) && n >= 1 && n <= 5);

    selectedPriceTiers = tiers;
    if (tiers.length === 1) {
      where.items = { some: { priceTier: tiers[0] } };
    } else if (tiers.length > 1) {
      where.items = { some: { priceTier: { in: tiers } } };
    }
  }

  if (query.startDate || query.endDate) {
    where.saleDate = {};
    if (query.startDate) {
      const parsedStart = new Date(query.startDate);
      if (!Number.isNaN(parsedStart.getTime())) where.saleDate.gte = parsedStart;
    }
    if (query.endDate) {
      const parsedEnd = new Date(query.endDate);
      if (!Number.isNaN(parsedEnd.getTime())) where.saleDate.lte = parsedEnd;
    }
  }

  if (query.search) {
    const search = String(query.search).trim();
    if (search) {
      where.OR = [
        { receiptCode: { contains: search, mode: "insensitive" } },
        { remarks: { contains: search, mode: "insensitive" } },
        { customer: { fullName: { contains: search, mode: "insensitive" } } },
        { customer: { customerCode: { contains: search, mode: "insensitive" } } },
        {
          items: {
            some: { description: { contains: search, mode: "insensitive" } },
          },
        },
      ];
    }
  }

  return { where, selectedPriceTiers };
};

const getSalesMetrics = async (actor, query = {}) => {
  const { where, selectedPriceTiers } = buildSalesWhereClause(actor, query);
  const canViewCost = OWNER_ADMIN_ROLES.has(actor?.role);

  const includeMarkup = parseBooleanFlag(query.includeMarkup, true);
  const includeInterest = parseBooleanFlag(query.includeInterest, true);

  const categorySet = parseCsvSet(query.categories);
  const allSalesCategory = !categorySet || categorySet.has("all");
  const catItems = categorySet?.has("items") || false;
  const catParts = categorySet?.has("parts") || false;
  const catServices = categorySet?.has("services") || false;

  const paymentSet = parseCsvSet(query.paymentMethods);
  const allPaymentMethods = !paymentSet || paymentSet.has("all");
  const payAr = paymentSet?.has("ar") || false;
  const payCash = paymentSet?.has("cash") || false;
  const payOnline = paymentSet?.has("online") || false;
  const payCheque = paymentSet?.has("cheque") || false;

  let totalTransactions = 0;
  let completedCount = 0;
  let refundedCount = 0;
  let totalRefundedAmount = 0;
  let scannedSalesCount = 0;

  let itemsRevenue = 0;
  let partsRevenue = 0;
  let serviceRevenue = 0;
  let itemsCost = 0;
  let partsCost = 0;
  let itemsMarkup = 0;
  let partsMarkup = 0;
  let totalMarkup = 0;
  let totalCost = 0;

  let totalInterest = 0;
  let totalArBalance = 0;

  let totalPhysicalCash = 0;
  let totalOnlinePayments = 0;
  let totalGcash = 0;
  let totalMaya = 0;
  let totalBankTransfer = 0;
  let totalCheque = 0;

  let computedGrandTotal = 0;
  let kabuuangSale = 0;

  const salesPersonsMap = new Map();

  let cursorId = null;
  let hasMore = true;

  while (hasMore) {
    const batch = await prisma.sale.findMany({
      where,
      orderBy: { id: "asc" },
      take: BATCH_SIZE,
      ...(cursorId ? { cursor: { id: cursorId }, skip: 1 } : {}),
      select: {
        id: true,
        status: true,
        grandTotal: true,
        amountPaid: true,
        serviceCharge: true,
        remarks: true,
        cashierId: true,
        cashier: {
          select: {
            id: true,
            username: true,
            fullName: true,
            role: true,
          },
        },
        creditAccount: {
          select: {
            termBasis: true,
            cashPromoTotalAmount: true,
            sourceTotalAmountSnapshot: true,
            downpaymentAmount: true,
            balanceAmount: true,
            totalCollected: true,
            regularPriceTotalAmount: true,
            remainingBalance: true,
          },
        },
        payments: {
          select: {
            paymentMethod: true,
            amount: true,
            referenceNo: true,
            remarks: true,
          },
        },
        items: {
          select: {
            id: true,
            itemId: true,
            description: true,
            itemNameSnapshot: true,
            quantity: true,
            unitPrice: true,
            lineTotal: true,
            priceTier: true,
            markupPercent: true,
            baseUnitPriceSnapshot: true,
            operationalUnitCostSnapshot: true,
            acquisitionUnitCostSnapshot: true,
            warrantyDuration: true,
          },
        },
        returnRequests: {
          where: { status: "COMPLETED" },
          select: {
            status: true,
            refundMethod: true,
            totalRefundAmount: true,
            items: {
              select: {
                saleItemId: true,
                quantity: true,
                lineRefundAmount: true,
              },
            },
          },
        },
      },
    });

    if (batch.length === 0) break;
    scannedSalesCount += batch.length;
    cursorId = batch[batch.length - 1].id;
    if (batch.length < BATCH_SIZE) hasMore = false;

    for (const sale of batch) {
      if (sale.status === "CANCELLED") continue;

      const creditAccount = normalizeCreditAccountForMetrics(
        sale.creditAccount,
        sale
      );
      const refundInfo = getSaleRefundBreakdown(sale, creditAccount);
      if (refundInfo.isFullyRefunded) {
        totalRefundedAmount += refundInfo.totalRefundAmount;
        refundedCount += 1;
        continue;
      }
      if (refundInfo.totalRefundAmount > 0) {
        totalRefundedAmount += refundInfo.totalRefundAmount;
        refundedCount += 1;
      }

      const rawSaleTotal = creditAccount
        ? Number(creditAccount.regularPriceTotalAmount || sale.grandTotal || 0)
        : Number(sale.grandTotal || 0);
      kabuuangSale += Math.max(rawSaleTotal - refundInfo.totalRefundAmount, 0);

      const spId =
        sale.cashier?.id ||
        sale.cashierId ||
        (sale.cashier?.fullName ? `name-${sale.cashier.fullName}` : "unassigned");
      const spName =
        sale.cashier?.fullName || sale.cashier?.username || "Unassigned Staff";
      if (!salesPersonsMap.has(spId)) {
        salesPersonsMap.set(spId, {
          id: spId,
          name: spName,
          username: sale.cashier?.username || "",
          role: sale.cashier?.role || "",
          totalSales: 0,
          count: 0,
          completedCount: 0,
        });
      }

      let salePhysicalCash = 0;
      let saleOnlinePayments = 0;
      let saleGcash = 0;
      let saleMaya = 0;
      let saleBankTransfer = 0;
      let saleCheque = 0;

      const salePayments = Array.isArray(sale.payments) ? sale.payments : [];
      if (salePayments.length > 0) {
        for (const p of salePayments) {
          const amt = Number(p.amount || 0);
          const m = String(p.paymentMethod || "").toUpperCase();
          const ref = String(p.referenceNo || "").toLowerCase();
          const rem = String(p.remarks || "").toLowerCase();

          if (m === "GCASH" || ref.includes("gcash") || rem.includes("gcash")) {
            saleOnlinePayments += amt;
            saleGcash += amt;
          } else if (
            m === "MAYA" ||
            m === "PAYMAYA" ||
            ref.includes("maya") ||
            rem.includes("maya")
          ) {
            saleOnlinePayments += amt;
            saleMaya += amt;
          } else if (
            m === "BANK_TRANSFER" ||
            ref.includes("bank") ||
            rem.includes("bank") ||
            ref.includes("transfer") ||
            rem.includes("transfer")
          ) {
            saleOnlinePayments += amt;
            saleBankTransfer += amt;
          } else if (isOnlinePaymentMethod(m, rem, ref)) {
            saleOnlinePayments += amt;
            saleBankTransfer += amt;
          } else if (m === "CASH") {
            salePhysicalCash += amt;
          } else if (m === "CHEQUE") {
            saleCheque += amt;
          } else if (m === "CARD") {
            saleOnlinePayments += amt;
          } else {
            salePhysicalCash += amt;
          }
        }
      } else {
        const upfrontPaid = Number(sale.amountPaid || 0);
        if (isOnlineSale(sale)) {
          saleOnlinePayments += upfrontPaid;
          const m = String(sale.paymentMethod || "").toUpperCase();
          if (m.includes("GCASH")) saleGcash += upfrontPaid;
          else if (m.includes("MAYA")) saleMaya += upfrontPaid;
          else saleBankTransfer += upfrontPaid;
        } else if (isChequeSale(sale)) {
          saleCheque += upfrontPaid;
        } else if (!creditAccount && upfrontPaid > 0) {
          salePhysicalCash += upfrontPaid;
        }
      }

      if (refundInfo.refundCash > 0) {
        salePhysicalCash = Math.max(salePhysicalCash - refundInfo.refundCash, 0);
      }
      if (refundInfo.refundGcash > 0) {
        saleGcash = Math.max(saleGcash - refundInfo.refundGcash, 0);
      }
      if (refundInfo.refundBankTransfer > 0) {
        saleBankTransfer = Math.max(
          saleBankTransfer - refundInfo.refundBankTransfer,
          0
        );
      }
      if (refundInfo.refundOnline > 0) {
        saleOnlinePayments = Math.max(
          saleOnlinePayments - refundInfo.refundOnline,
          0
        );
      }

      totalPhysicalCash += salePhysicalCash;
      totalOnlinePayments += saleOnlinePayments;
      totalGcash += saleGcash;
      totalMaya += saleMaya;
      totalBankTransfer += saleBankTransfer;
      totalCheque += saleCheque;

      if (creditAccount) {
        totalPhysicalCash += Number(creditAccount.totalCollected || 0);
      }

      let saleInterest = 0;
      if (creditAccount) {
        const regularTotal = Number(creditAccount.regularPriceTotalAmount || 0);
        const promoTotal = Number(
          creditAccount.cashPromoTotalAmount ||
            creditAccount.sourceTotalAmountSnapshot ||
            sale.grandTotal ||
            0
        );
        saleInterest = Math.max(regularTotal - promoTotal, 0);
        totalInterest += saleInterest;

        const remainingAr = Number(
          creditAccount.remainingBalance ??
            Number(creditAccount.balanceAmount || 0) -
              Number(creditAccount.totalCollected || 0)
        );
        totalArBalance += Math.max(remainingAr, 0);
      }

      const saleServiceCharge = Number(sale.serviceCharge || 0);
      let saleServiceFromItems = 0;
      let salePartsFromItems = 0;
      let saleItemsFromItems = 0;
      let salePartsMarkup = 0;
      let saleItemsMarkup = 0;
      let salePartsCost = 0;
      let saleItemsCost = 0;

      const items = Array.isArray(sale.items) ? sale.items : [];
      for (const line of items) {
        const { netQty, netLineTotal, returnedQty } = getNetLineMetrics(
          line,
          refundInfo
        );
        if (netQty <= 0 && returnedQty > 0) continue;

        const qty = netQty;
        const lineTotal = netLineTotal;
        if (isServiceLaborLine(line)) {
          saleServiceFromItems += lineTotal;
        } else {
          const isPart = isServicePartLine(line);
          let unitCost = Number(
            line.operationalUnitCostSnapshot || line.acquisitionUnitCostSnapshot || 0
          );
          if (unitCost <= 0 && Number(line.baseUnitPriceSnapshot || 0) > 0) {
            unitCost = Number(line.baseUnitPriceSnapshot);
          }
          const costTotal = unitCost > 0 ? unitCost * qty : 0;

          const markupPct = Number(line.markupPercent || 0);
          const baseUnit = Number(line.baseUnitPriceSnapshot || 0);
          const unitPrice = Number(line.unitPrice || 0);
          let lineMarkup = 0;
          if (markupPct > 0 && baseUnit > 0) {
            lineMarkup = Math.max(unitPrice - baseUnit, 0) * qty;
          } else if (markupPct > 0 && unitPrice > 0) {
            const approxBase = unitPrice / (1 + markupPct / 100);
            lineMarkup = Math.max(unitPrice - approxBase, 0) * qty;
          } else if (baseUnit > 0 && unitPrice > baseUnit) {
            lineMarkup = (unitPrice - baseUnit) * qty;
          } else if (unitCost > 0 && unitPrice > unitCost) {
            lineMarkup = (unitPrice - unitCost) * qty;
          }

          if (isPart) {
            salePartsFromItems += lineTotal;
            salePartsMarkup += lineMarkup;
            salePartsCost += costTotal;
          } else {
            const lineTier = Number(line.priceTier || 1);
            const matchesTier =
              !catItems ||
              selectedPriceTiers.length === 0 ||
              selectedPriceTiers.includes(lineTier);

            if (matchesTier) {
              saleItemsFromItems += lineTotal;
              saleItemsMarkup += lineMarkup;
              saleItemsCost += costTotal;
            }
          }
        }
      }

      partsRevenue += salePartsFromItems;
      partsMarkup += salePartsMarkup;
      partsCost += salePartsCost;

      itemsRevenue += saleItemsFromItems;
      itemsMarkup += saleItemsMarkup;
      itemsCost += saleItemsCost;

      totalMarkup += salePartsMarkup + saleItemsMarkup;
      totalCost += salePartsCost + saleItemsCost;
      serviceRevenue += saleServiceFromItems + saleServiceCharge;

      const hasParts = salePartsFromItems > 0;
      const hasItems = saleItemsFromItems > 0;
      const hasServices = saleServiceFromItems + saleServiceCharge > 0;

      let matchesCategory = false;
      if (allSalesCategory) {
        matchesCategory = true;
      } else {
        if (catItems && hasItems) matchesCategory = true;
        if (catParts && hasParts) matchesCategory = true;
        if (catServices && hasServices) matchesCategory = true;
      }

      const hasCash = hasCashPayment({ ...sale, creditAccount });
      const hasAr = Boolean(creditAccount);
      const hasOnline = isOnlineSale(sale);
      const hasCheque = isChequeSale(sale);

      let matchesPayment = false;
      if (allPaymentMethods) {
        matchesPayment = true;
      } else {
        if (payAr && hasAr) matchesPayment = true;
        if (payCash && hasCash) matchesPayment = true;
        if (payOnline && hasOnline) matchesPayment = true;
        if (payCheque && hasCheque) matchesPayment = true;
      }

      if (!matchesCategory || !matchesPayment) continue;

      totalTransactions += 1;
      if (sale.status === "COMPLETED") completedCount += 1;

      let effectiveSaleTotal = 0;
      const includeItems = allSalesCategory || catItems;
      const includeParts = allSalesCategory || catParts;
      const includeServices = allSalesCategory || catServices;

      if (includeItems && hasItems) {
        const itemBase = Math.max(saleItemsFromItems - saleItemsMarkup, 0);
        effectiveSaleTotal += itemBase + (includeMarkup ? saleItemsMarkup : 0);
      }
      if (includeParts && hasParts) {
        const partBase = Math.max(salePartsFromItems - salePartsMarkup, 0);
        effectiveSaleTotal += partBase + (includeMarkup ? salePartsMarkup : 0);
      }
      if (includeServices && hasServices) {
        effectiveSaleTotal += saleServiceFromItems + saleServiceCharge;
      }
      if (hasAr && includeInterest) {
        effectiveSaleTotal += saleInterest;
      }

      computedGrandTotal += effectiveSaleTotal;
      const sp = salesPersonsMap.get(spId);
      sp.totalSales += effectiveSaleTotal;
      sp.count += 1;
      if (sale.status === "COMPLETED") sp.completedCount += 1;
    }
  }

  const effectiveItemsProfit = includeMarkup
    ? Math.max(itemsRevenue - itemsCost, 0)
    : Math.max(itemsRevenue - itemsMarkup - itemsCost, 0);
  const effectivePartsProfit = includeMarkup
    ? Math.max(partsRevenue - partsCost, 0)
    : Math.max(partsRevenue - partsMarkup - partsCost, 0);
  const overallGrossProfit =
    effectiveItemsProfit +
    effectivePartsProfit +
    serviceRevenue +
    (includeInterest ? totalInterest : 0);

  const salesPersonsList = Array.from(salesPersonsMap.values()).sort(
    (a, b) => b.totalSales - a.totalSales
  );
  const topSalesPerson = salesPersonsList.length > 0 ? salesPersonsList[0] : null;

  return {
    isServerAggregated: true,
    scannedSalesCount,
    totalTransactions,
    completedCount,
    refundedCount,
    totalRefundedAmount,
    itemsRevenue,
    effectiveItemsRevenue: includeMarkup
      ? itemsRevenue
      : Math.max(itemsRevenue - itemsMarkup, 0),
    itemsCost: canViewCost ? itemsCost : null,
    itemsMarkup,
    itemsProfit: canViewCost ? effectiveItemsProfit : null,
    partsRevenue,
    effectivePartsRevenue: includeMarkup
      ? partsRevenue
      : Math.max(partsRevenue - partsMarkup, 0),
    partsCost: canViewCost ? partsCost : null,
    partsMarkup,
    partsProfit: canViewCost ? effectivePartsProfit : null,
    physicalRevenue: itemsRevenue + partsRevenue,
    effectivePhysicalRevenue: includeMarkup
      ? itemsRevenue + partsRevenue
      : Math.max(itemsRevenue + partsRevenue - totalMarkup, 0),
    serviceRevenue,
    totalMarkup,
    totalCost: canViewCost ? totalCost : null,
    totalInterest,
    totalArBalance,
    totalPhysicalCash,
    totalOnlinePayments,
    totalGcash,
    totalMaya,
    totalBankTransfer,
    totalCheque,
    totalCollectedCash: totalPhysicalCash + totalOnlinePayments + totalCheque,
    estimatedProfit: canViewCost ? overallGrossProfit : null,
    overallGrossProfit: canViewCost ? overallGrossProfit : null,
    computedGrandTotal,
    kabuuangSale,
    salesPersonsList,
    topSalesPerson,
  };
};

module.exports = {
  getSalesMetrics,
};
