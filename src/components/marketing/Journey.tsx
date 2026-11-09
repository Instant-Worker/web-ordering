"use client";

import { useId, useRef, useState, type KeyboardEvent } from "react";
import type { SiteLocale } from "@/lib/marketing/routes";
import { Scene } from "./Illustrations";
import { CounterMock, CrmMock, PhoneShot } from "./Mockups";

interface Step {
  step: string;
  title: string;
  body: string;
}

/**
 * A guest's visit in five stages, as tabs: a stage's picture changes with the tab. Arrow keys, Home
 * and End move between tabs (WAI-ARIA tabs pattern). Nothing advances on its own, so a guest reading
 * a step is never moved on.
 */
export function Journey({ locale, steps, label }: { locale: SiteLocale; steps: Step[]; label: string }) {
  const [active, setActive] = useState(0);
  const baseId = useId();
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);

  const select = (index: number) => {
    const next = (index + steps.length) % steps.length;
    setActive(next);
    tabs.current[next]?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const moves: Record<string, number> = {
      ArrowRight: active + 1,
      ArrowDown: active + 1,
      ArrowLeft: active - 1,
      ArrowUp: active - 1,
      Home: 0,
      End: steps.length - 1,
    };
    if (!(event.key in moves)) return;
    event.preventDefault();
    select(moves[event.key]);
  };

  return (
    <div className="journey">
      <div className="journey__tabs" role="tablist" aria-label={label} aria-orientation="vertical">
        {steps.map((step, i) => (
          <button
            key={step.step}
            ref={(node) => {
              tabs.current[i] = node;
            }}
            type="button"
            role="tab"
            id={`${baseId}-tab-${i}`}
            aria-selected={i === active}
            aria-controls={`${baseId}-panel`}
            tabIndex={i === active ? 0 : -1}
            className="journey__tab"
            onClick={() => setActive(i)}
            onKeyDown={onKeyDown}
          >
            <span className="journey__num" aria-hidden="true">
              {i + 1}
            </span>
            <span className="journey__text">
              <small>{step.step}</small>
              <strong>{step.title}</strong>
              <span className="journey__body">{step.body}</span>
            </span>
          </button>
        ))}
      </div>
      <div
        className="journey__stage"
        role="tabpanel"
        id={`${baseId}-panel`}
        aria-labelledby={`${baseId}-tab-${active}`}
        tabIndex={0}
      >
        <div className="journey__visual" key={active}>
          <JourneyVisual index={active} locale={locale} label={steps[active].title} />
        </div>
      </div>
    </div>
  );
}

function JourneyVisual({ index, locale, label }: { index: number; locale: SiteLocale; label: string }) {
  switch (index) {
    case 0:
      return <PhoneShot shot="menu" label={label} />;
    case 1:
      return <PhoneShot shot="dish" label={label} />;
    case 2:
      return <PhoneShot shot="cart" label={label} />;
    case 3:
      return <Scene name="scan" />;
    case 4:
      return (
        <div className="journey__pair">
          <CounterMock locale={locale} label={label} />
          <PhoneShot shot="status" label="" className="journey__pair-phone" />
        </div>
      );
    default:
      return <CrmMock locale={locale} label={label} />;
  }
}
