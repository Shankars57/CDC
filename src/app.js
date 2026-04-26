function json(res, statusCode, payload) {
  res.writeHead(statusCode, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(payload));
}

function getConsumerId(req) {
  const rawValue = req.headers["x-consumer-id"];

  if (Array.isArray(rawValue)) {
    return rawValue[0]?.trim() ?? "";
  }

  return rawValue?.trim() ?? "";
}

export function createApp({ exportService, clock = () => new Date() }) {
  return async function app(req, res) {
    try {
      const url = new URL(req.url ?? "/", "http://localhost");

      if (req.method === "GET" && url.pathname === "/health") {
        json(res, 200, {
          status: "ok",
          timestamp: clock().toISOString()
        });
        return;
      }

      if (req.method === "GET" && url.pathname === "/exports/watermark") {
        const consumerId = getConsumerId(req);

        if (!consumerId) {
          json(res, 400, { error: "X-Consumer-ID header is required." });
          return;
        }

        const watermark = await exportService.getWatermark(consumerId);

        if (!watermark) {
          json(res, 404, { error: "Watermark not found." });
          return;
        }

        json(res, 200, {
          consumerId: watermark.consumerId,
          lastExportedAt: watermark.lastExportedAt.toISOString()
        });
        return;
      }

      if (req.method === "POST" && url.pathname.startsWith("/exports/")) {
        const consumerId = getConsumerId(req);

        if (!consumerId) {
          json(res, 400, { error: "X-Consumer-ID header is required." });
          return;
        }

        if (url.pathname === "/exports/full") {
          json(res, 202, exportService.startFullExport(consumerId));
          return;
        }

        if (url.pathname === "/exports/incremental") {
          json(res, 202, exportService.startIncrementalExport(consumerId));
          return;
        }

        if (url.pathname === "/exports/delta") {
          json(res, 202, exportService.startDeltaExport(consumerId));
          return;
        }
      }

      json(res, 404, { error: "Not found." });
    } catch (error) {
      json(res, 500, { error: error.message });
    }
  };
}
