Create an inventory management system ERD for a retail shop. Follow the design plan below. Create tables with proper relationships and add necessary fields.

<design_plan>
# Retail Store Inventory Management — Minimal Database Plan

The MVP will contain only 7 essential entities.

1. **Products** — Stores product information, SKU, barcode, cost price, and selling price.
2. **Categories** — Organizes products into categories.
3. **Suppliers** — Stores supplier information.
4. **Inventory** — Tracks current stock quantities for each product.
5. **Purchases** — Records product purchases from suppliers.
6. **Sales** — Records customer sales transactions.
7. **Sale Items** — Stores individual products, quantities, and selling prices within each sale.

## Key Relationships

- One Category can have many Products.
- One Supplier can have many Purchases.
- One Purchase can contain multiple Products.
- One Product can appear in multiple Purchases.
- One Sale can contain multiple Sale Items.
- One Product can appear in multiple Sale Items.
- Inventory maintains the current stock quantity of each Product.

## Design Requirements

- Use a separate Sale Items entity to support multiple products per sale.
- Purchases should also support multiple products through a purchase line-item relationship. If needed, introduce a `Purchase Items` entity as the eighth table.
- Update inventory when purchases are received and sales are completed.
- Preserve historical selling prices in Sale Items.
- Prevent stock from becoming negative.
- Use UUID primary keys and appropriate foreign-key constraints.

**Scope:** Single retail store, basic product management, supplier purchases, inventory tracking, and sales.
</design_plan>
