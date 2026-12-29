const express = require("express");
const router = express.Router();
const {
  setServiceTask,
  setShortenUrl,
} = require("../controllers/service.controller");
const { createZabbixCase } = require("../controllers/zabbix.controller");

router.post("/setproblem", setServiceTask);
router.post("/shortedurl", setShortenUrl);

/**
 * @openapi
 * /service/zabbix:
 *   post:
 *     summary: เปิดเคสแจ้งปัญหา (helpdesk) จาก Zabbix alert
 *     description: >
 *       อ้างลูกค้าด้วย customerCode ตรง ๆ ไม่ผูก LINE และไม่ส่งข้อความหาลูกค้า
 *       ยิงซ้ำด้วย eventId เดิมจะไม่สร้างเคสใหม่ (คืนเลขเคสเดิม)
 *     tags:
 *       - Service
 *     parameters:
 *       - in: header
 *         name: x-zabbix-secret
 *         required: true
 *         schema:
 *           type: string
 *         description: ต้องตรงกับ env ZABBIX_WEBHOOK_SECRET
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [eventId, customerCode, description]
 *             properties:
 *               eventId:
 *                 type: string
 *                 maxLength: 50
 *                 description: Zabbix {EVENT.ID} — ใช้กันเคสซ้ำ
 *               customerCode:
 *                 type: string
 *                 maxLength: 30
 *               description:
 *                 type: string
 *                 maxLength: 500
 *               host:
 *                 type: string
 *                 maxLength: 150
 *                 description: Zabbix {HOST.NAME} — แสดงเป็นผู้แจ้ง
 *               severity:
 *                 type: string
 *                 description: Zabbix {EVENT.SEVERITY} หรือ {EVENT.NSEVERITY} — แปลงเป็น minor | major | critical
 *               cmpId:
 *                 type: string
 *                 maxLength: 20
 *                 description: ระบุเมื่อ customerCode ซ้ำข้ามบริษัท
 *     responses:
 *       200:
 *         description: >
 *           สำเร็จ — created=true พร้อม ticket/taskNo หรือ created=false
 *           พร้อม reason (duplicate | outofservice)
 *       400:
 *         description: field ไม่ครบหรือเกินความยาว
 *       401:
 *         description: x-zabbix-secret ไม่ถูกต้อง
 *       404:
 *         description: ไม่พบ customerCode
 *       503:
 *         description: ยังไม่ได้ตั้ง ZABBIX_WEBHOOK_SECRET บน server
 */
router.post("/zabbix", createZabbixCase);

module.exports = router;
