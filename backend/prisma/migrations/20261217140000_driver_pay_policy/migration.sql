BEGIN;

CREATE TABLE public.driver_pay_policy (
  id text PRIMARY KEY CHECK (id = 'company'),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  "fixedSalaryMonthly" integer NOT NULL CHECK ("fixedSalaryMonthly" >= 0),
  "tripBasePay" integer NOT NULL CHECK ("tripBasePay" >= 0),
  "perKmPay" integer NOT NULL CHECK ("perKmPay" >= 0),
  "lateShiftPayPerHour" integer NOT NULL CHECK ("lateShiftPayPerHour" >= 0),
  "nightPayPercent" integer NOT NULL CHECK ("nightPayPercent" >= 30),
  "mealAllowance" integer NOT NULL CHECK ("mealAllowance" >= 0),
  "updatedAt" timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE public.driver_pay_policy ENABLE ROW LEVEL SECURITY;

INSERT INTO public.driver_pay_policy (id, "fixedSalaryMonthly", "tripBasePay", "perKmPay",
  "lateShiftPayPerHour", "nightPayPercent", "mealAllowance")
VALUES ('company', 10000000, 100000, 1000, 20000, 30, 40000);

COMMIT;
