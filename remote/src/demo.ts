// The demo repo's bugs, so anyone can try Loop Runner from a work item without setting up a repo. Each is a real bug
// in https://github.com/NileetSavale/looprunner-demo-shop with a failing test as its check.
import { config, type WorkItem } from "./runs.js";

export const DEMO_REPO = process.env.DEMO_REPO_URL ?? "https://github.com/NileetSavale/looprunner-demo-shop";

export const DEMO_BUGS = [
  { key: "quantity", title: "Quantities are ignored at checkout", check: "node --test test/quantity.test.js",
    spec: "Customers who buy more than one of an item are only charged for one. Items without a quantity count as 1." },
  { key: "coupon", title: "A 10% coupon makes the order free", check: "node --test test/coupon.test.js",
    spec: "A 10% coupon should take 10% off the subtotal, but the order total comes out wrong." },
  { key: "shipping", title: "Orders of exactly $50 still pay shipping", check: "node --test test/shipping.test.js",
    spec: "Free shipping should start at $50.00, but an order of exactly $50.00 is still charged shipping." },
  { key: "format", title: "Receipts show $12.5 instead of $12.50", check: "node --test test/format.test.js",
    spec: "Receipts and emails show cents wrong: $12.5 instead of $12.50, and $12.5 instead of $12.05." },
  { key: "tax", title: "Half a cent of tax is rounded down", check: "node --test test/tax.test.js test/refund.test.js",
    spec: "Tax of 7.5 cents is charged as 7 cents. Half a cent should round up." },
];

// The work item as a demo run sees it: the chosen bug on the demo repo, with the work item's own context kept
export function demoItem(item: WorkItem, bugKey: string): WorkItem | undefined {
  const bug = DEMO_BUGS.find((b) => b.key === bugKey);
  if (!bug) return undefined;
  return { ...item, summary: bug.title, description: `${bug.spec}\n\nRepo: ${DEMO_REPO || config.repoUrl}\nCheck: ${bug.check}` };
}

// Whether the work item names its own repo; if not, the panel offers the demo
export const namesRepo = (description: string) => /^\s*Repo:\s*\S/im.test(description);
