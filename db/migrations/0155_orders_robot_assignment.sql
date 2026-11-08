-- The Hasil report (ROB-06b) counts a guest as a session in the window when the guest was assigned in it or placed an
-- order in it. That needs the order to name the assignment it came from, not only the arm. Old orders keep NULL.
ALTER TABLE orders ADD COLUMN robot_assignment_id uuid REFERENCES robot_arm_assignment(id);
CREATE INDEX orders_robot_assignment_idx ON orders (merchant_id, robot_assignment_id) WHERE robot_assignment_id IS NOT NULL;
