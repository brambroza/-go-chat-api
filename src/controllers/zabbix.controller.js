// src/controllers/zabbix.controller.js
// ---------------------------------------------------------------------------
// Zabbix webhook → เปิดเคสแจ้งปัญหา (helpdesk)
//   POST /api/service/zabbix
//   ป้องกันด้วย header x-zabbix-secret = ZABBIX_WEBHOOK_SECRET (env · ไม่ตั้ง = ปิดใช้งาน 503)
//   อ้างลูกค้าด้วย customerCode ตรง ๆ — ไม่ผูก LINE userId และไม่ push ข้อความหาลูกค้า
//   แจ้งกลุ่ม LINE ทีม service ด้วย sendLineToTeamSevice (ตัวเดียวกับเคสจาก LIFF)
//   กันเคสซ้ำด้วย eventId ที่ฝั่ง SP (dbo.setServiceFormZabbix) — ยิงซ้ำได้ผลเดิม
// ---------------------------------------------------------------------------
const crypto = require("crypto");
const { connectDB, sql } = require("../config/database");
const { getIO } = require("../utils/socket");
const { sendLineToTeamSevice } = require("./line.constroller");

const MAX_EVENT_ID_LEN = 50;
const MAX_CUSTOMER_CODE_LEN = 30;
const MAX_DESCRIPTION_LEN = 500;
const MAX_HOST_LEN = 150;
const MAX_CMPID_LEN = 20;

/**
 * เทียบ secret แบบ constant-time (กัน timing attack)
 * @param {string} given ค่าที่ client ส่งมา
 * @param {string} expected ค่าจาก env
 * @returns {boolean} true ถ้าตรงกัน
 */
function secretMatches(given, expected) {
  const a = Buffer.from(String(given || ""), "utf8");
  const b = Buffer.from(String(expected), "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * แปลง severity ของ Zabbix (ชื่อหรือเลข 0-5) เป็น priority ของ helpdesk
 * ค่า priority ต้องตรงกับที่ CRM ใช้: minor | major | critical
 * @param {unknown} severity ค่า {EVENT.SEVERITY} หรือ {EVENT.NSEVERITY}
 * @returns {"minor"|"major"|"critical"} priority
 */
function mapSeverityToPriority(severity) {
  const value = String(severity ?? "").trim().toLowerCase();
  if (["5", "4", "disaster", "high", "critical"].includes(value)) return "critical";
  if (["2", "1", "0", "warning", "information", "info", "not classified", "minor"].includes(value)) {
    return "minor";
  }
  return "major"; // average / ไม่ส่ง / ค่าที่ไม่รู้จัก
}

/**
 * ตรวจ field ข้อความที่บังคับ
 * @param {unknown} value ค่าจาก body
 * @param {number} maxLen ความยาวสูงสุด
 * @returns {string|null} ค่าที่ trim แล้ว หรือ null ถ้าไม่ผ่าน
 */
function requiredText(value, maxLen) {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const text = String(value).trim();
  if (!text || text.length > maxLen) return null;
  return text;
}

/**
 * เวลาไทย (UTC+7) รูปแบบ "YYYY-MM-DD HH:mm:ss" สำหรับ notification
 * @returns {string}
 */
function bangkokNowString() {
  return new Date(Date.now() + 7 * 60 * 60 * 1000)
    .toISOString()
    .replace("T", " ")
    .substring(0, 19);
}

/**
 * แจ้ง CRM แบบ realtime ว่ามีเคสใหม่ + กระดิ่งถึงผู้ถูก assign
 * error ที่นี่ไม่ทำให้ request ล้ม — เคสถูกสร้างไปแล้ว
 * @param {import("mssql").ConnectionPool} pool connection pool
 * @param {{problemId: string, cmpId: string, userAssign: string, host: string, description: string}} info ข้อมูลเคส
 * @returns {Promise<void>}
 */
async function notifyCrm(pool, info) {
  const { problemId, cmpId, userAssign, host, description } = info;
  try {
    const io = getIO();
    io.emit("helpdesk:new", {
      userId: "",
      displayName: host,
      description,
      oaId: "",
      cmpId,
      taskNo: problemId,
      imagePath: "",
    });

    if (!userAssign) return;

    const title = `มีเคสใหม่ Ticket: ${problemId} จาก ${host} เรื่อง ${description} `.substring(0, 500);
    const linkTo = `/productservice/servicerequest/${problemId}`;

    await pool
      .request()
      .input("CmpId", sql.NVarChar(100), cmpId)
      .input("userTo", sql.NVarChar(100), userAssign)
      .input("userFrom", sql.NVarChar(100), "0")
      .input("id", sql.VarChar(100), problemId)
      .input("Title", sql.VarChar(500), title)
      .input("Category", sql.VarChar(500), title)
      .input("type", sql.VarChar(50), "friendline")
      .input("linkTo", sql.VarChar(500), linkTo)
      .input("ModuleFormName", sql.VarChar(500), "/productservice/servicerequest")
      .input("DocNo", sql.VarChar(100), problemId)
      .input("RevNo", sql.Int, 0)
      .input("AvatarUrl", sql.VarChar(100), "")
      .execute("dbo.setNotificationLineChat");

    const msgNotification = {
      id: problemId,
      type: "friendline",
      title,
      category: title,
      isUnRead: true,
      avatarUrl: "",
      createdAt: bangkokNowString(),
      isUnAlert: true,
      urllink: linkTo,
      sendFrom: "zabbix",
      moduleFormName: "/productservice/servicerequest",
      isUnReadMenu: true,
      docNo: problemId,
      revNo: 0,
    };

    // emit หลังบันทึก DB เสร็จ (ลำดับเดียวกับ createHelpdeskCase)
    io.to(`notification_${cmpId}_${userAssign}`).emit(
      "ReceiveNotification",
      JSON.stringify([msgNotification]),
    );
  } catch (err) {
    console.error("zabbix notifyCrm error:", err?.message || err);
  }
}

/**
 * POST /api/service/zabbix — เปิดเคสแจ้งปัญหาจาก Zabbix alert
 * body: { eventId, customerCode, description, host?, severity?, cmpId? }
 * @param {import("express").Request} req
 * @param {import("express").Response} res
 */
exports.createZabbixCase = async (req, res) => {
  const secret = process.env.ZABBIX_WEBHOOK_SECRET;
  if (!secret) {
    return res
      .status(503)
      .json({ message: "zabbix webhook disabled (ZABBIX_WEBHOOK_SECRET not set)" });
  }
  if (!secretMatches(req.headers["x-zabbix-secret"], secret)) {
    return res.status(401).json({ message: "unauthorized" });
  }

  try {
    const body = req.body || {};

    const eventId = requiredText(body.eventId, MAX_EVENT_ID_LEN);
    if (!eventId || !/^[A-Za-z0-9._:-]+$/.test(eventId)) {
      return res
        .status(400)
        .json({ message: `eventId is required (max ${MAX_EVENT_ID_LEN}, A-Z a-z 0-9 . _ : -)` });
    }

    const customerCode = requiredText(body.customerCode, MAX_CUSTOMER_CODE_LEN);
    if (!customerCode) {
      return res
        .status(400)
        .json({ message: `customerCode is required (max ${MAX_CUSTOMER_CODE_LEN})` });
    }

    const description = requiredText(body.description, MAX_DESCRIPTION_LEN);
    if (!description) {
      return res
        .status(400)
        .json({ message: `description is required (max ${MAX_DESCRIPTION_LEN})` });
    }

    let host = "Zabbix";
    if (body.host !== undefined && body.host !== null && body.host !== "") {
      host = requiredText(body.host, MAX_HOST_LEN);
      if (!host) {
        return res.status(400).json({ message: `host is invalid (max ${MAX_HOST_LEN})` });
      }
    }

    let cmpId = "";
    if (body.cmpId !== undefined && body.cmpId !== null && body.cmpId !== "") {
      cmpId = requiredText(body.cmpId, MAX_CMPID_LEN);
      if (!cmpId) {
        return res.status(400).json({ message: `cmpId is invalid (max ${MAX_CMPID_LEN})` });
      }
    }

    const priority = mapSeverityToPriority(body.severity);

    const pool = await connectDB();
    const result = await pool
      .request()
      .input("EventId", sql.VarChar(50), eventId)
      .input("CustomerCode", sql.NVarChar(30), customerCode)
      .input("Descriptions", sql.NVarChar(500), description)
      .input("RequestBy", sql.NVarChar(200), `Zabbix: ${host}`)
      .input("Priority", sql.VarChar(50), priority)
      .input("CmpId", sql.VarChar(50), cmpId)
      .execute("dbo.setServiceFormZabbix");

    const row = result.recordset && result.recordset[0];
    if (!row) {
      console.error("❌ setServiceFormZabbix ไม่คืนผลลัพธ์ — event", eventId);
      return res.status(500).json({ message: "Internal server error" });
    }

    const state = String(row.State ?? "").trim();

    if (state === "notfound") {
      return res.status(404).json({ message: "customerCode not found" });
    }
    if (state === "outofservice") {
      // ลูกค้าหมดสัญญาบริการ — กติกาเดียวกับ LIFF ไม่เปิดเคส (ตอบ 200 กัน Zabbix retry วน)
      return res.json({ success: true, created: false, reason: "outofservice" });
    }
    if (state === "duplicate") {
      return res.json({
        success: true,
        created: false,
        reason: "duplicate",
        ticket: row.ProblemId,
        taskNo: row.TaskNo,
      });
    }
    if (state !== "created" || !row.ProblemId) {
      console.error("❌ setServiceFormZabbix state ไม่รองรับ:", state, "event", eventId);
      return res.status(500).json({ message: "Internal server error" });
    }

    await notifyCrm(pool, {
      problemId: String(row.ProblemId),
      cmpId: String(row.CmpId ?? ""),
      userAssign: String(row.userAssign ?? "").trim(),
      host,
      description,
    });

    // แจ้งกลุ่ม LINE ทีม service (Flex + mention ผู้ดูแลเคส) เหมือนเคสจาก LIFF
    // ฟังก์ชันนี้จับ error เองแล้วคืน false — ส่งไม่ผ่านไม่ทำให้ request ล้ม (เคสถูกสร้างแล้ว)
    let teamNotified = false;
    try {
      teamNotified = (await sendLineToTeamSevice(String(row.ProblemId), description)) === true;
    } catch (err) {
      console.error("zabbix sendLineToTeamSevice error:", err?.message || err);
    }

    return res.json({
      success: true,
      created: true,
      teamNotified,
      ticket: row.ProblemId,
      taskNo: row.TaskNo,
      priority,
    });
  } catch (err) {
    console.error("createZabbixCase error:", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

// export เพื่อทดสอบ
exports._internal = { secretMatches, mapSeverityToPriority, requiredText };
