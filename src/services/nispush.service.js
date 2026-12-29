// ══════════════════════════════════════════════════════════════════
// NIS chat push bridge — แจ้ง coreapi ให้ส่ง Expo push เมื่อมีข้อความแชทตั๋วใหม่
//   POST {NIS_COREAPI_URL}/api/nis/push/chat-message  header x-internal-secret
//   coreapi เลือกผู้รับเอง (ช่างที่รับงาน + SM ยกเว้นผู้ส่ง) และกันส่งซ้ำต่อนาที
//
// env:
//   NIS_INTERNAL_SECRET — secret เดียวกับ /api/nis/realtime/notify; ไม่ตั้ง = ปิดฟีเจอร์ (ไม่ส่ง)
//   NIS_COREAPI_URL     — optional, base URL ของ coreapi; ไม่ตั้ง = https://api.nisolution.co.th
//
// best-effort: ล้ม/timeout แค่ log — ห้ามกระทบการส่งข้อความแชท
// ══════════════════════════════════════════════════════════════════
const axios = require("axios");

const DEFAULT_COREAPI_URL = "https://api.nisolution.co.th";
const TIMEOUT_MS = 5000;
const MAX_TEXT_LEN = 300; // coreapi ตัดเหลือ 100 ตัวอักษรอยู่แล้ว — ไม่ต้องส่งข้อความยาวทั้งก้อน

/**
 * ขอให้ coreapi ส่ง push แจ้งข้อความแชทใหม่ (fire-and-forget)
 * @param {object} msg
 * @param {string} msg.cmpid รหัสบริษัท
 * @param {string} msg.ticketId ตั๋วที่คุยกัน
 * @param {string} msg.sender userlogin ของผู้ส่ง (จาก JWT)
 * @param {string} msg.senderName ชื่อแสดงผลผู้ส่ง
 * @param {string} msg.text ข้อความ (อาจว่างเมื่อส่งไฟล์แนบ)
 * @param {boolean} msg.hasAttachment มีไฟล์แนบหรือไม่
 * @returns {Promise<void>} resolve เสมอ (ไม่ throw)
 */
async function notifyChatPush({ cmpid, ticketId, sender, senderName, text, hasAttachment }) {
  const secret = process.env.NIS_INTERNAL_SECRET;
  if (!secret) return; // ไม่ได้ตั้ง secret = ปิด push แชท

  const baseUrl = (process.env.NIS_COREAPI_URL || DEFAULT_COREAPI_URL).replace(/\/+$/, "");
  try {
    await axios.post(
      `${baseUrl}/api/nis/push/chat-message`,
      {
        cmpId: cmpid,
        ticketId,
        senderUsername: sender,
        senderName,
        text: (text || "").slice(0, MAX_TEXT_LEN),
        hasAttachment: !!hasAttachment,
      },
      { headers: { "x-internal-secret": secret }, timeout: TIMEOUT_MS }
    );
  } catch (err) {
    // ไม่ log เนื้อข้อความ/secret — แค่สถานะพอให้ไล่ปัญหาได้
    console.warn(
      `[nis] chat push failed ticket=${ticketId}:`,
      err?.response?.status || err?.code || err?.message
    );
  }
}

module.exports = { notifyChatPush };
