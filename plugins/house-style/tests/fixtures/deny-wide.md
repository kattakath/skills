# Example Architecture Note

| | |
|---|---|
| **Prepared For** | An Example Team |
| **Date** | 2026-12-22 |

## How the Parts Connect

Service A calls service B over HTTPS.

```text
┌─────────────────────────────────────────────────────────────────────────────┐
│ Service A                                                                  │
└────────────────────────────────────────────────────────────────────────────┘
        │
        ▼
┌──────────┐    ┌──────────┐
│ B        ├───►│ C        │
└──────────┘    └──────────┘
```

## Next Steps

- Measure the latency.
