import json
import os
import runpy
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch


class SetupTripTest(unittest.TestCase):
    def test_live_mounts(self):
        setup = runpy.run_path(
            str(Path(__file__).resolve().parents[1] / "ops/setup-trip.py")
        )
        with (
            tempfile.TemporaryDirectory() as directory,
            patch.dict(os.environ, {}, clear=True),
        ):
            data = Path(directory).resolve()
            (data / "data").mkdir()
            (data / "db").mkdir()
            (data / "db/tt.db").touch()
            (data / "certs").mkdir()
            config = data / "data/app_config_prod.json"
            config.write_text("{}")
            mounts = [
                {"Type": "bind", "Source": str(path), "Destination": dest}
                for path, dest in [
                    (data / "db", "/app/db"),
                    (config, "/app/data/app_config_prod.json"),
                    (data / "certs", "/app/web/certs"),
                ]
            ]

            def detect():
                with patch(
                    "subprocess.check_output",
                    side_effect=[setup["DEFAULT_APP"], json.dumps(mounts)],
                ):
                    return setup["deployment_data"]()

            self.assertEqual(detect(), data)
            with (
                patch.dict(os.environ, DATA_DIR=str(data / "wrong")),
                self.assertRaisesRegex(SystemExit, "DATA_DIR"),
            ):
                detect()
            mounts[1]["Source"] = str(data / "different.json")
            with self.assertRaisesRegex(SystemExit, "app_config_prod"):
                detect()
            mounts[0]["Type"] = "volume"
            with self.assertRaisesRegex(SystemExit, "volumes"):
                detect()
            self.assertEqual(config.read_text(), "{}")
