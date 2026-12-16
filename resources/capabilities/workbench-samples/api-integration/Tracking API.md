# Ivy Logistics tracking API

Version 1.0.0. The carrier, orders and shipments are fictional. Configure a separate local HTTP service and look up parcels from the existing order page. Use the authorized sandbox, version and authentication for a real provider.

## Look up one shipment

`GET /v1/shipments/{trackingNumber}`

A tracking number starts with `PK-` followed by six digits, for example `PK-240801`. The request has no body. The local service requires no credentials. The order backend reads the service address and the browser queries through the order application.

| Result | HTTP | Response and action |
| --- | --- | --- |
| Tracking available | 200 | Display `trackingNumber`, `status` and `events`. |
| Missing | 404 | `SHIPMENT_NOT_FOUND`. Let the user correct the number and try again. |
| Timeout | No response | Cancel at the client deadline, preserve the number and offer a retry. |

Sample statuses are `in_transit` and `delivered`. Each event has `occurredAt` in ISO 8601 with time zone, `location` and `description`, newest first.

## Integration cases

1. `PK-240801` shows In transit and Hangzhou transfer center.
2. `PK-000000` shows Shipment not found and preserves the number.
3. The first request for `PK-240809` waits without an HTTP response. Check timeout feedback and preserved input. Retry should show Delivered and Binjiang delivery station.

Tracking cases.json defines the local responses and their order. Record the actual sandbox, version, possible values and tested behavior when integrating a real provider.
