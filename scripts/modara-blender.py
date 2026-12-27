"""Run directly for one GLB or call register() once for the current Blender session."""
from pathlib import Path
import runpy

import bpy

_helpers = runpy.run_path(str(Path(__file__).resolve().with_name("modara-preview.py")))
tr = _helpers["tr"]
publish = _helpers["publish"]


def export_preview():
    def export(path):
        result = bpy.ops.export_scene.gltf(
            filepath=str(path), export_format="GLB", check_existing=False,
            use_active_scene=True, use_selection=False, export_cameras=False, export_lights=False,
            export_animations=True, export_skins=True, export_morph=True,
            will_save_settings=False,
        )
        if "FINISHED" not in result:
            raise RuntimeError(tr(
                "Blender 未完成 GLB 导出，请检查 glTF 导出器",
                "Blender could not export the GLB. Check the glTF exporter.",
            ))

    return publish(bpy.data.filepath, (".blend",), ".glb", export)


def register():
    if hasattr(bpy.types, "EXPORT_SCENE_OT_modara_preview"):
        return

    class EXPORT_SCENE_OT_modara_preview(bpy.types.Operator):
        bl_idname = "export_scene.modara_preview"
        bl_label = tr("Modara · 同步预览 (.glb)", "Modara · Sync preview (.glb)")
        bl_description = tr(
            "将当前场景导出到已保存工程旁边，不会保存工程",
            "Export the active scene beside the current project without saving the project",
        )

        def execute(self, context):
            try:
                output = export_preview()
            except Exception as error:
                self.report({"ERROR"}, str(error))
                return {"CANCELLED"}
            self.report({"INFO"}, tr("已同步 ", "Synced ") + str(output))
            return {"FINISHED"}

    def draw(menu, context):
        menu.layout.operator(EXPORT_SCENE_OT_modara_preview.bl_idname)

    bpy.utils.register_class(EXPORT_SCENE_OT_modara_preview)
    bpy.types.TOPBAR_MT_file_export.append(draw)


if __name__ == "__main__":
    export_preview()
