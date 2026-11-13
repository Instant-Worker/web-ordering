# Motion

One set of motion tokens for every Servana service, so a sheet, a toast or a saved row moves the same way wherever it appears. Servana Order and Servana Studio use them today; CRM screens and Servana Counter are meant to adopt them as they are built. The web tokens live in `src/app/motion.css` (CSS) and `src/lib/motion.ts` (scripts). `tests/motion-tokens.test.ts` keeps the two equal and fails when a stylesheet declares its own duration or curve (in a transition, an animation or a custom property) or when a `.ts`/`.tsx` file writes its own curve, `ease` keyword or duration string. The Compose values below are for native parts of Servana Counter; nothing in this repository checks them, so keep them in step by hand.

When to animate, and which states every interactive component must have (loading, error, success, empty, disabled): [`docs/design/motion-dan-state.md`](design/motion-dan-state.md).

## Rules

1. Motion explains a change: where a dish went, what was removed, which store is live, that a save worked. Decoration alone does not earn motion.
2. Use a token for every duration, delay and curve. In CSS, write `var(--motion-*)` and `var(--ease-*)`; stagger with `calc(var(--i) * var(--motion-stagger))`. In scripts, import `motionDuration`, `motionEasing` and `prefersReducedMotion` from `@/lib/motion`.
3. Things arrive with `enter` and leave with `exit`. Leaving is one step shorter than arriving.
4. Animate `transform` and `opacity`. Avoid animating layout properties except for a row folding away.
5. Reduced motion: `motion.css` turns every animation and transition into an instant change for guests and staff who ask for it. Scripted motion must check `prefersReducedMotion()` and jump to the end state. Animated dish photos show their still frame (ADR-013).
6. Nothing waits on motion. Controls stay usable while something animates, and an exit that holds an element on screen uses the same token as its CSS animation.

## Durations

| Token | ms | Use |
| --- | --- | --- |
| `press` | 120 | A control acknowledges a tap. |
| `fast` | 160 | Hover, colour, a toggle or checked option. A small thing leaving. |
| `base` | 240 | A chip, toast, count or removed row appears or leaves. A sheet closes. |
| `emphasis` | 320 | A surface arrives: sheet, dock, panel, toast. |
| `slow` | 480 | A page or section settles in. A result is celebrated. |
| `travel` | 640 | Something moves between two places (a dish flying to the cart). |
| `ambient` | 1600 | Loops that show ongoing work or a live state (a pulse, a shimmer). |
| `pulse` | 1200 | One slow flash, once, that says a live thing just changed (a number turning ready on the queue screen, ORD2-13b). Reduced motion: no flash, a still border for the same time. |
| `stagger` | 40 | Delay between items in a list that enters together. |

## Curves

| Token | Value | Use |
| --- | --- | --- |
| `standard` | `cubic-bezier(0.2, 0, 0, 1)` | State changes in place. |
| `enter` | `cubic-bezier(0.22, 1, 0.36, 1)` | Things arriving. |
| `exit` | `cubic-bezier(0.4, 0, 1, 1)` | Things leaving. |
| `travel` | `cubic-bezier(0.65, 0, 0.35, 1)` | Moving between two places. |
| `pop` | `cubic-bezier(0.34, 1.56, 0.64, 1)` | Feedback worth noticing: a count going up, an item landing. |

`linear` is allowed for spinners and scroll-driven animation.

## Add to cart (ORD2-12, issue #1283)

The photo of the dish flies to the cart icon. Owner, 13 Nov 2026, values from `gerak-keranjang/prototipe.html`. All numbers live in `cartFly` in `src/lib/motion.ts` (scripted only, no CSS twin); tune them there.

| Step | Code | Value |
| --- | --- | --- |
| Lift: photo rises, scale 1.18, shadow | `cartFly.lift` | 280 ms, `enter` |
| Flight: shrinks, turns -3 to 4 degrees, two trail copies at 0.25 and 0.5 opacity, 70 ms apart | `cartFly.fly`, `easeInOutCubic` | 1100 ms |
| Arc: how far the path bows to the side | `cartFly.bulge` | 90 px |
| Impact: icon scale 1.3, two rings | `cartFly.impact` | 400 ms, `pop` |
| Rupiah count | `cartFly.count` | 300 ms |
| Pause: the screen reader note stays | `cartFly.settle` | 400 ms |

The cart bar holds its count and amount until the photo lands (`useCartLanding`). The photo is the cover, held still (first frame for a GIF). At most 3 photos fly at once; a further tap lands without a photo and no tap is blocked. When the cart icon is not on screen the photo fades where it is. Reduced motion: no flight; the icon and amount fade back in over `fast` (160 ms) and a screen reader hears "Ditambahkan ke keranjang". The design README says the lift scale is 1.05, the impact scale 1.22 and the count 240 ms; the prototype the owner approved uses 1.18, 1.3 and 300 ms, so the code follows the prototype.

## Servana Order v2 tokens

Servana Order v2 (ORD2-12, ADR-101; the only guest UI since 6 Nov 2026, no flag) has its own set from Figcraft board 12a. A guest screen of Servana Order uses these; the base tokens above stay for Studio and the screens not yet moved. Code names follow the table above, with a `v2` prefix in CSS (`--motion-v2-*`, `--distance-v2-*`) and `motionV2`, `distanceV2`, `gallerySpring` in `src/lib/motion.ts`.

| Design token | Code | Value |
| --- | --- | --- |
| `duration.instant` | `motionV2.instant` | 100 ms: stepper, small change |
| `duration.quick` | `motionV2.quick` | 220 ms: accordion, error |
| `duration.base` | `motionV2.base` | 280 ms: sheet rising, next step |
| card to dish | `motionV2.cardDetail` | 300 ms (the photo alone uses `shared`) |
| `duration.shared` | `motionV2.shared` | 420 ms: shared photo, photo flying to the cart |
| rupiah amount changing | `motionV2.amount` | 300 ms |
| `ease.out` | `--ease-enter` | `cubic-bezier(0.22, 1, 0.36, 1)` (same value, no new token) |
| `ease.inOut` | `--ease-travel` | `cubic-bezier(0.65, 0, 0.35, 1)` (same value, no new token) |
| `spring.gallery` | `gallerySpring` | stiffness 260, damping 28, mass 1, about 400 ms; Web Animations gets it as a `linear()` curve from `springEasing` |
| `distance.step` | `distanceV2.step` | 24 px: a step slides this far while it fades |
| error shake | `motionV2.shakeDuration`, `shakeCount`, `distanceV2.shake` | 200 ms, 2 times, 4 px |
| `motion.reduced` | `motionV2.reducedFade` | Every transition becomes a 120 ms linear fade with no movement; dish animations hold their still frame from the start; no shake. Not applied yet: `reducedFade` is only a token, and the v2 screens apply it as they are built (ORD2-12 parts b to e); until then `motion.css` turns v2 motion into an instant change like classic. |

The design's `slow`, `travel`, `ambient` and `stagger` are the existing tokens; v2 reuses them.

## Shared keyframes

`motion.css` defines `motion-fade-in`, `motion-rise-in`, `motion-pop-in`, `motion-shake` (a rejected form), `motion-spin`, `motion-pulse` (a live dot, in `currentColor`) and `motion-shimmer` (loading placeholders). The loader scenes keep their own keyframes in `src/app/serving-loader.css`. A service keeps its own keyframes only for motion that exists nowhere else, such as the page fade (`route-in`, fade plus 98% zoom, `motionV2.quick`) in Servana Order.

## Loaders

Waiting shows a serving scene from `src/components/motion/ServingLoader.tsx` (ADR-030), never a bare ring. Pick by the kind of wait:

| Scene | Use |
| --- | --- |
| `cloche` | A page or screen is being brought out (route `loading.tsx`, Counter start-up). |
| `wok` | Something is being worked on: a total, a menu the AI is reading, CRM numbers. |
| `bowl` | Waiting on something live: an order with the kitchen, new orders. |
| `ServingSpinner` | Inside a button or a row that already says what is happening. |

Scenes loop on `ambient` and stagger parts by `stagger`. Their colours come from the brand (`--brand-*`, else Counter's `--c-*`). With reduced motion they hold one still frame. A loader fades in after `fast`, so a quick load shows nothing. `ServingLoader` is a `role="status"` region with its label; `ServingSpinner` is silent unless given a label. A native Counter screen should draw the same scenes in Compose with the numbers below.

## Servana Counter (Android)

Use the same numbers in Jetpack Compose:

```kotlin
object ServanaMotion {
    const val PRESS = 120
    const val FAST = 160
    const val BASE = 240
    const val EMPHASIS = 320
    const val SLOW = 480
    const val TRAVEL = 640
    const val AMBIENT = 1600
    const val STAGGER = 40

    val Standard = CubicBezierEasing(0.2f, 0f, 0f, 1f)
    val Enter = CubicBezierEasing(0.22f, 1f, 0.36f, 1f)
    val Exit = CubicBezierEasing(0.4f, 0f, 1f, 1f)
    val Travel = CubicBezierEasing(0.65f, 0f, 0.35f, 1f)
    val Pop = CubicBezierEasing(0.34f, 1.56f, 0.64f, 1f)
}
```

When the system animator scale is 0 (Android's reduced-motion setting), skip to the end state.
