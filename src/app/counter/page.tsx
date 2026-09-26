import { CounterApp } from "@/components/counter/CounterApp";

/* Servana Counter runs entirely on the device: it talks to /api/counter/v1 with the device and cashier tokens. */
export default function CounterPage() {
  return <CounterApp />;
}
