import { OrderStatusExperience } from "@/components/ordering/OrderStatusExperience";

export default async function OrderStatusPage({ params }: { params: Promise<{ orderId: string }> }) {
  const { orderId } = await params;
  return <OrderStatusExperience orderId={orderId.toLowerCase()} />;
}
