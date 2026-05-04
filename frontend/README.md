This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## Simulation visualization (thesis / CPP norms)

Playback uses **`components/SimCanvas.tsx`** (p5.js canvas). Styling follows common academic **Coverage Path Planning** conventions for occluders vs unseen area:

| Element | Representation |
|--------|------------------|
| **Moving obstacles (O)** | Fill **`#FFD700`** (gold) with a thin darker gold stroke for edge definition. Same gold is used in **`MapEditor`** for static obstacle path cells so editor and playback match. |
| **Dynamic shadow (Sh)** | **Only** free cells that lie **inside at least one seeker’s view-radius disk** (same Euclidean cutoff as LoS) **and** are **not** in joint Bresenham visibility — i.e. occluded *within range* (behind a wall/obstacle). **Two-tone checkerboard** (slate-200 / slate-400), shared via **`lib/checkeredOcclusion.ts`**. |
| **Beyond all view disks** | **Solid black** — no pattern. These cells are simply out of range, not “shadow”. |
| **Visible free cells** | Light grey fill (`~218`) when in joint LoS. |
| **Hiders / seekers** | Drawn **after** floor + checker + obstacle layer so red/blue agents remain clearly visible on top of occluded cells. |

**Engine parity:** LoS uses the same Bresenham rules as the backend, with blockers **only** from map **walls** plus **`frame.o`** (current moving obstacle positions). Editor obstacle **path paint** is not used for occlusion — it only records waypoints for the API; otherwise phantom “trails” would appear where no gold block sits.

## Busy Mall (Lulu Kochi GF template)

The **Busy Mall** preset (`lib/environments.ts` → `busyMall`) is a discrete **interior-only** abstraction of **Lulu Mall, Kochi** ground floor (west anchors, Celebrate, central retail, food pocket, east hypermarket). Documentation and reference screenshots live under **[`docs/BUSY_MALL.md`](docs/BUSY_MALL.md)** and [`docs/maps/`](docs/maps/) (`lulu-kochi-gf-reference.png`, `busy-mall-simulator-map.png`).

## Getting Started

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.
