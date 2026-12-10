// Copyright (c) 2026 developerasaad
// All rights reserved.

package sales

import "testing"

// TestRoundMoneyEliminatesParsedVsComputedDrift is the regression for the
// independent financial review's B-1 finding: the JSON wire parses decimals
// into float64, and an UNROUNDED computed derivation can drift from the
// SAME value parsed directly — so an exact-total payment was spuriously
// rejected at the `paid > finalTotal` boundary.
//
// The REAL defect case (probed, not guessed): total 100.10 − discount 0.20
// computes to 99.89999999999999147349 while the customer's payment 99.90
// parses to 99.90000000000000568434 — the parsed payment sits one drift
// ABOVE the computed total and the boundary check rejects a legitimate
// full payment.
//
// roundMoney on BOTH sides of every derivation/comparison makes the cents
// boundary exact: both values normalize to the identical float64 nearest
// 99.90, and the boundary comparison is stable.
func TestRoundMoneyEliminatesParsedVsComputedDrift(t *testing.T) {
	// The probed repro case (RUNTIME float64 variables — an untyped
	// constant expression would be folded exactly by the compiler and
	// hide the drift).
	var total, discount float64 = 100.10, 0.20
	computedFinal := roundMoney(roundMoney(total) - roundMoney(discount) - roundMoney(0))
	parsedPayment := roundMoney(99.90)

	// The drift premise itself: the UNROUNDED subtraction really does land
	// below the parsed payment of the same cent value (guards the hazard —
	// if float parsing ever changes, this pin catches it).
	unrounded := total - discount
	if !(unrounded < parsedPayment) {
		t.Fatalf("expected the unrounded subtraction to drift below the parsed payment (drift=%v)",
			parsedPayment-unrounded)
	}

	// The correction: both sides normalize to the identical cents double.
	if computedFinal != parsedPayment {
		t.Fatalf("the computed final total and the parsed payment must normalize to the same cents value: computed=%v parsed=%v",
			computedFinal, parsedPayment)
	}
	if parsedPayment > computedFinal {
		t.Fatalf("an exact-total payment must NOT be rejected: paid=%v final=%v", parsedPayment, computedFinal)
	}

	// Boundary table: cents-normalized comparisons must behave exactly.
	cases := []struct {
		total, discount, credit, paid float64
		wantReject                    bool
	}{
		{100.10, 0.20, 0, 99.90, false},  // the probed exact-total case
		{100.10, 0.20, 0, 99.91, true},   // one cent over → reject
		{100.10, 0.20, 0, 99.89, false},  // one cent under → accept
		{100.20, 45.20, 0, 55.00, false}, // the probed 54.99999999999998578 case
		{200.50, 100.20, 0, 100.30, false},
		{10000.5, 0, 0, 4000, false}, // the existing A-scenario values
		{999.99, 0.99, 0, 999.00, false},
		{999.99, 0.99, 0, 999.01, true}, // one cent over
	}
	for _, tc := range cases {
		total := roundMoney(tc.total)
		discount := roundMoney(tc.discount)
		credit := roundMoney(tc.credit)
		final := roundMoney(total - discount - credit)
		if final < 0 {
			final = 0
		}
		paid := roundMoney(tc.paid)
		gotReject := paid > final
		if gotReject != tc.wantReject {
			t.Fatalf("total=%v discount=%v credit=%v paid=%v: wantReject=%v got=%v (final=%v)",
				tc.total, tc.discount, tc.credit, tc.paid, tc.wantReject, gotReject, final)
		}
	}

	// Rounding sanity: cents only, half-up at the half-cent.
	for v, want := range map[float64]float64{
		100.2949999: 100.29,
		100.295:     100.3,
		100.3000001: 100.3,
		0.005:       0.01,
		0.0049999:   0,
	} {
		if got := roundMoney(v); got != want {
			t.Fatalf("roundMoney(%v) = %v, want %v", v, got, want)
		}
	}
}
