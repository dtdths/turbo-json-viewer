/**
 * 内置示例文档（ADR-0032 §2）：
 * 约 2KB 的精简电商订单 API 响应，零网络请求、随懒加载 chunk 按需载入；
 * 含嵌套对象、数组、布尔/空值与超出 2^53−1 的 64 位雪花整数 ID（直接体现无损大整数）。
 */
export const SAMPLE_DOC_NAME = 'sample-orders.json';

export const SAMPLE_DOC_JSON = `{
  "service": "order-gateway",
  "region": "ap-east-1",
  "request_id": 297532588187238660,
  "meta": {
    "page": 1,
    "page_size": 5,
    "has_more": true,
    "next_cursor": "cur_01J9X7M2K8",
    "warnings": null
  },
  "orders": [
    {
      "order_id": 900719925474099312,
      "customer": "Lin Chen",
      "tier": "pro",
      "total": 249.5,
      "currency": "USD",
      "paid": true,
      "tags": ["priority", "express"],
      "items": [
        { "sku": "KB-75-ISO", "name": "Mechanical Keyboard", "qty": 1, "price": 189.5 },
        { "sku": "MP-XL-BLK", "name": "Desk Mat XL", "qty": 2, "price": 30.0 }
      ]
    },
    {
      "order_id": 900719925474099455,
      "customer": "Mina Sato",
      "tier": "standard",
      "total": 42.0,
      "currency": "USD",
      "paid": true,
      "tags": ["standard"],
      "items": [
        { "sku": "CB-USBC-2M", "name": "Braided USB-C Cable", "qty": 3, "price": 14.0 }
      ]
    },
    {
      "order_id": 900719925474099608,
      "customer": "Alex Rivera",
      "tier": "enterprise",
      "total": 512.0,
      "currency": "USD",
      "paid": true,
      "tags": ["priority", "invoice"],
      "items": [
        { "sku": "MON-ARM-2", "name": "Dual Monitor Arm", "qty": 2, "price": 256.0 }
      ]
    },
    {
      "order_id": 900719925474099721,
      "customer": "Noah Kim",
      "tier": "standard",
      "total": 88.5,
      "currency": "USD",
      "paid": false,
      "tags": ["pending-payment"],
      "items": [
        { "sku": "HUB-7P", "name": "7-Port USB Hub", "qty": 1, "price": 88.5 }
      ]
    },
    {
      "order_id": 900719925474099890,
      "customer": "Sofia Rossi",
      "tier": "pro",
      "total": 319.0,
      "currency": "USD",
      "paid": true,
      "tags": ["express", "gift"],
      "items": [
        { "sku": "MIC-PRO-1", "name": "Studio Condenser Mic", "qty": 1, "price": 279.0 },
        { "sku": "POP-FLT", "name": "Acoustic Pop Filter", "qty": 1, "price": 40.0 }
      ]
    }
  ]
}
`;
