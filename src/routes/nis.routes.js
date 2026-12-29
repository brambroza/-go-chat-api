// NIS realtime routes (M-RT1, + M-RT2 PDF attachment) — mount ใต้ /api/nis (ดู routes/index.js)
const express = require("express");
const multer = require("multer");
const path = require("path");
const fs = require("fs");
const router = express.Router();

const nisauth = require("../middlewares/nisauth.middleware");
const {
  getChatHistory,
  postNotify,
  uploadChatAttachment,
} = require("../controllers/nisrealtime.controller");

// ── multer: อัปโหลดไฟล์แนบแชท NIS (รูป / PDF / เอกสาร — ดู ALLOWED_ATTACHMENT_TYPES) ──
// เก็บชั่วคราวที่ tmp ก่อน แล้วคอนโทรลเลอร์ค่อยย้ายไป uploads/{cmpid}/nischat/{ticketId}/
// (ตาม pattern เดียวกับ line.routes.js/uploadfiles ที่ไม่ผูก destination กับ field อื่นใน body)
const uploadBase = "/usr/src/app/uploads"; // <- path ตรงกับ docker -v (เดียวกับ line.constroller.js)
const tmpUploadDir = path.join(uploadBase, "nischat_tmp");
fs.mkdirSync(tmpUploadDir, { recursive: true });

function uuidv4() {
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

/** uuid + นามสกุลไฟล์เดิม — ห้ามใช้ file.originalname ตรง ๆ เป็นชื่อไฟล์บนดิสก์ */
function sanitizeFileName(originalName) {
  const ext = path.extname(originalName || "").toLowerCase();
  return `${uuidv4()}${ext}`;
}

// นามสกุลที่รับ → mimetype ที่ยอมให้คู่กัน (allowlist — ไฟล์เสิร์ฟจากโฮสต์เดียวกับ API
// จึงห้ามรับ .html/.svg/.js ที่เบราว์เซอร์รันสคริปต์ได้)
// เอกสาร Office/ข้อความ: เบราว์เซอร์บางเครื่องส่ง mimetype ว่าง → multer เห็นเป็น octet-stream จึงยอมให้
const OCTET = "application/octet-stream";
const ALLOWED_ATTACHMENT_TYPES = {
  ".pdf": ["application/pdf"],
  ".jpg": ["image/jpeg"],
  ".jpeg": ["image/jpeg"],
  ".png": ["image/png"],
  ".gif": ["image/gif"],
  ".webp": ["image/webp"],
  ".doc": ["application/msword", OCTET],
  ".docx": ["application/vnd.openxmlformats-officedocument.wordprocessingml.document", OCTET],
  ".xls": ["application/vnd.ms-excel", OCTET],
  ".xlsx": ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", OCTET],
  ".ppt": ["application/vnd.ms-powerpoint", OCTET],
  ".pptx": ["application/vnd.openxmlformats-officedocument.presentationml.presentation", OCTET],
  ".txt": ["text/plain", OCTET],
  ".csv": ["text/csv", "application/csv", "application/vnd.ms-excel", "text/plain", OCTET],
};

/**
 * รับเฉพาะไฟล์ใน allowlist (รูป / PDF / เอกสาร Office / txt / csv) — เช็คทั้งนามสกุลและ mimetype
 * ไม่ผ่าน = ปฏิเสธไฟล์ (ไม่ throw) แล้วให้ controller ตอบ 400
 * @param {import("express").Request} req
 * @param {{originalname:string,mimetype:string}} file
 * @param {(err: Error|null, accept: boolean) => void} cb
 * @returns {void}
 */
function attachmentFileFilter(req, file, cb) {
  const ext = path.extname(file.originalname || "").toLowerCase();
  const allowedMimes = ALLOWED_ATTACHMENT_TYPES[ext];
  const mimetype = String(file.mimetype || "").toLowerCase();
  if (!allowedMimes || !allowedMimes.includes(mimetype)) {
    req.fileValidationError =
      "file type not allowed (allowed: pdf, jpg, jpeg, png, gif, webp, doc, docx, xls, xlsx, ppt, pptx, txt, csv)";
    return cb(null, false);
  }
  return cb(null, true);
}

const attachmentUpload = multer({
  storage: multer.diskStorage({
    destination: (_, __, cb) => cb(null, tmpUploadDir),
    filename: (_, file, cb) => cb(null, sanitizeFileName(file.originalname)),
  }),
  fileFilter: attachmentFileFilter,
  limits: { fileSize: 20 * 1024 * 1024 }, // 20MB กันไฟล์ใหญ่ผิดปกติ (ไม่มี precedent เดิมในนี้ ตั้งเผื่อไว้)
});

// history แชทต่อ ticket — ต้องมี token NIS (coreapi)
router.get("/chat/:ticketId/messages", nisauth, getChatHistory);

// อัปโหลดไฟล์แนบ (รูป / PDF / เอกสาร) สำหรับแชท NIS — ได้ url กลับไปส่งต่อผ่าน nis:chat:send (attachmentUrl)
router.post(
  "/chat/:ticketId/upload",
  nisauth,
  attachmentUpload.single("file"),
  uploadChatAttachment
);

// internal notify bridge — auth ด้วย x-internal-secret ภายใน controller (ไม่ใช่ JWT)
router.post("/realtime/notify", postNotify);

module.exports = router;
