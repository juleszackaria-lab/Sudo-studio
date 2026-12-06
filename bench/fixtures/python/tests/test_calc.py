import unittest

from app.calc import moyenne, somme


class TestCalc(unittest.TestCase):
    def test_somme(self):
        self.assertEqual(somme(2, 298), 300)

    def test_moyenne(self):
        self.assertEqual(moyenne([2, 4]), 3)


if __name__ == '__main__':
    unittest.main()
