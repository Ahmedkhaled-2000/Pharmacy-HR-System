---
type: "query"
date: "2026-11-24T19:50:04.764934+00:00"
question: "Deep inspection of POS and OutOfStock in Windows src-windows vs Web/Backend"
contributor: "graphify"
outcome: "useful"
source_nodes: ["PosSalesEngine", "PosCheckoutViewModel", "EdaSearchService", "OrdersDashboardViewModel", "PosSystemView", "OutstockSystemView", "POSProvider"]
---

# Q: Deep inspection of POS and OutOfStock in Windows src-windows vs Web/Backend

## Answer

Expanded from original query via vocab: [pos, outstock, outofstock, cashier, thermal, drugeye, eda, outbox, procurement]. Traversed PosSalesEngine, PosCheckoutViewModel, EdaSearchService, OrdersDashboardViewModel, PosSystemView, OutstockSystemView, POSProvider. Found src-windows WinUI 3 POS/OutOfStock modules are early prototypes (~1,168 lines across PharmaPOS.App, Modules.POS, Modules.OutOfStock) disconnected from SQLite/DurableOutboxService/EscPosThermalDriver/EdaSearchService/ApiClient, whereas Web POS (46 files, 29,428 lines) and Web OutStock (70 files, 78,071 lines) plus server/outstock-manager.js & stock-manager.js implement full multi-window POS, FEFO batches, clinical interaction checks, insurance, returns, shifts, 3 OutStock portals, iSupply, PharmaFly, and AI OCR.

## Outcome

- Signal: useful

## Source Nodes

- PosSalesEngine
- PosCheckoutViewModel
- EdaSearchService
- OrdersDashboardViewModel
- PosSystemView
- OutstockSystemView
- POSProvider