from app.road_matrix_repair import (
    count_pareto_dominated_matrix_pairs,
    repair_pareto_dominated_matrix_pairs,
)


def test_repairs_pareto_dominated_pairs_over_multiple_passes():
    # Initially only 0->2 (1500, 58) is dominated by 0->1->2 (1400, 55).
    # 3->2 (1550, 62) is NOT dominated by 3->0->2 (1600, 63) until 0->2 updates at k=1,
    # requiring a second pass to relax 3->0->2 -> (1500, 60).
    distances = [
        [0, 200, 1500, 9000],
        [210, 0, 1200, 9000],
        [1390, 1210, 0, 9000],
        [100, 250, 1550, 0],
    ]
    durations = [
        [0, 10, 58, 900],
        [10, 0, 45, 900],
        [54, 46, 0, 900],
        [5, 20, 62, 0],
    ]

    assert count_pareto_dominated_matrix_pairs(distances, durations) == 1
    repairs = repair_pareto_dominated_matrix_pairs(distances, durations)

    assert repairs == 2
    assert count_pareto_dominated_matrix_pairs(distances, durations) == 0
    assert distances[0][2] == 1400 and durations[0][2] == 55
    assert distances[3][2] == 1500 and durations[3][2] == 60
    # Non-dominated trade-off 2->0 (1390/54 vs 1410/56) stays untouched.
    assert distances[2][0] == 1390 and durations[2][0] == 54


def test_preserves_diagonal_and_distance_time_tradeoffs():
    # 0->1->2 is shorter in distance (110 < 120) but slower in duration (25 > 20) -> NOT dominated.
    distances = [
        [0, 50, 120],
        [50, 0, 60],
        [120, 60, 0],
    ]
    durations = [
        [0, 10, 20],
        [10, 0, 15],
        [20, 15, 0],
    ]

    assert count_pareto_dominated_matrix_pairs(distances, durations) == 0
    assert repair_pareto_dominated_matrix_pairs(distances, durations) == 0
    assert distances[0][2] == 120 and durations[0][2] == 20


def test_repairs_weak_pareto_dominance_when_equal_distance_is_faster():
    distances = [
        [0, 50, 110],
        [50, 0, 60],
        [110, 60, 0],
    ]
    durations = [
        [0, 10, 30],
        [10, 0, 15],
        [25, 15, 0],
    ]

    assert count_pareto_dominated_matrix_pairs(distances, durations) == 1
    assert repair_pareto_dominated_matrix_pairs(distances, durations) == 1
    assert distances[0][2] == 110 and durations[0][2] == 25
    assert count_pareto_dominated_matrix_pairs(distances, durations) == 0
