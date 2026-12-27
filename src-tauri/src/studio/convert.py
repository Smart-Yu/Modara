# Runs under Blender in a separate process. No text blocks from the project are executed.
import bpy
import sys

project, output = sys.argv[sys.argv.index("--") + 1:]
bpy.ops.wm.open_mainfile(filepath=project, load_ui=False, use_scripts=False)
options = dict(
    filepath=output, export_format="GLB", export_cameras=False, export_lights=False,
    export_animations=True, export_skins=True, export_morph=True, check_existing=False
)
if "FINISHED" not in bpy.ops.export_scene.gltf(**options):
    raise RuntimeError("The project could not be exported")
