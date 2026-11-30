"""Settlement-size weights for the city-night bake (pure Python, no deps).

Run: python3 tests/settlement_weight_test.py
"""
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "scripts"))

from bake_roads.settlement_weight import (  # noqa: E402
    CELL_M,
    FARM_W,
    MAJOR_ROAD_BOOST,
    RURAL_W,
    SettlementField,
    VILLAGE_W,
    settlement_weight,
    size_class,
)


def grid_block(x0, z0, n, step=CELL_M):
    """n buildings spread over distinct cells in a square block."""
    side = int(n ** 0.5) + 1
    out = []
    for k in range(n):
        i, j = k % side, k // side
        out.append((x0 + i * step + 1.0, z0 + j * step + 1.0,
                    8.0, 8.0, 6.0, 0.0))
    return out


def check(cond, msg):
    if not cond:
        raise AssertionError(msg)
    print("ok -", msg)


def test_weight_curve():
    check(abs(settlement_weight(0) - FARM_W) < 1e-12, "no settlement -> farm")
    check(abs(settlement_weight(5) - FARM_W) < 1e-12, "5 objects -> farm")
    check(abs(settlement_weight(10) - 0.12) < 1e-9,
          "10 objects starts the hamlet ramp at 0.12")
    w199 = settlement_weight(199)
    check(0.12 < w199 <= VILLAGE_W, "199 objects stays under the village cap")
    check(abs(settlement_weight(200) - VILLAGE_W) < 1e-9,
          "200 objects -> town ramp starts at the village cap")
    w1000 = settlement_weight(1000)
    check(VILLAGE_W < w1000 < 0.8, "1000 objects is mid-ramp")
    check(abs(settlement_weight(1999) - 0.8) < 0.01,
          "1999 objects approaches the town ceiling 0.8")
    check(abs(settlement_weight(2000) - 1.0) < 1e-12, "2000 -> city full")
    check(abs(settlement_weight(50000) - 1.0) < 1e-12, "large city -> full")
    prev = 0.0
    mono = True
    for n in range(0, 2500, 10):
        w = settlement_weight(n)
        if w + 1e-12 < prev:
            mono = False
        prev = w
    check(mono, "weight is monotonic in size")
    check(size_class(199) == "village" and size_class(200) == "town"
          and size_class(2000) == "city", "size class boundaries")


def test_clusters():
    # 150 objects in one block and a 250-object block 1 km away
    small = grid_block(0.0, 0.0, 150)
    big = grid_block(1000.0, 0.0, 250)
    field = SettlementField(small + big)
    st = field.stats()
    check(st["clusters"] == 2, "two separated blocks -> two clusters")
    check(st["classes"]["village"][0] == 1 and st["classes"]["town"][0] == 1,
          "150 -> village, 250 -> town")
    w = field.building_weights(small + big)
    check(all(v <= VILLAGE_W + 1e-9 for v in w[:150]),
          "village buildings stay at or below the village cap")
    check(all(v > VILLAGE_W for v in w[150:]),
          "town buildings get above-village weight")


def test_linking_gap():
    # two blocks separated by one empty cell (gap < 70 m) join into one
    a = grid_block(0.0, 0.0, 120)
    b = grid_block(0.0 + 10 * CELL_M + 2 * CELL_M, 0.0, 120)
    st = SettlementField(a + b).stats()
    check(st["clusters"] == 1 and st["largest"][0] == 240,
          "blocks 70 m apart link into one 240-object settlement")
    # a 4-cell gap (> 70 m) does not link
    c = grid_block(0.0 + 10 * CELL_M + 5 * CELL_M, 0.0, 120)
    st = SettlementField(a + c).stats()
    check(st["clusters"] == 2, "blocks 140 m apart stay separate")


def test_street_weights():
    village = grid_block(0.0, 0.0, 150)
    city = grid_block(5000.0, 0.0, 2500)
    field = SettlementField(village + city)
    segs = [
        (0.0, 0.0, 100.0, 0.0, 5.0),           # village street, minor
        (0.0, 0.0, 100.0, 0.0, 8.5),           # village street, primary
        (5000.0, 0.0, 5200.0, 0.0, 5.0),       # city minor street
        (5000.0, 0.0, 5200.0, 0.0, 8.5),       # city primary street
        (90000.0, 90000.0, 90100.0, 90000.0, 8.5),  # no settlement nearby
    ]
    w = field.segment_weights(segs)
    v150 = settlement_weight(150)
    check(abs(w[0] - v150) < 1e-9, "village minor street follows village weight")
    check(abs(w[1] - v150) < 1e-9,
          "village major street is not boosted")
    check(w[1] <= VILLAGE_W, "village major street stays under the cap")
    check(abs(w[2] - 1.0) < 1e-9, "city minor street full")
    check(abs(w[3] - 1.0) < 1e-9, "city major street capped at 1.0")
    check(abs(w[4] - RURAL_W) < 1e-9, "rural street at farm weight")
    mid = grid_block(20000.0, 0.0, 500)
    town = SettlementField(mid).segment_weights(
        [(20000.0, 0.0, 20100.0, 0.0, 8.5), (20000.0, 0.0, 20100.0, 0.0, 5.0)])
    base = settlement_weight(500)
    check(abs(town[0] - min(1.0, base * MAJOR_ROAD_BOOST)) < 1e-9,
          "town major street boosted by MAJOR_ROAD_BOOST")
    check(abs(town[1] - base) < 1e-9, "town minor street not boosted")


if __name__ == "__main__":
    test_weight_curve()
    test_clusters()
    test_linking_gap()
    test_street_weights()
    print("settlement_weight_test: all passed")
