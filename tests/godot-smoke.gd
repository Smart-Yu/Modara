extends SceneTree

func _init():
    var asset = load(OS.get_cmdline_user_args()[0])
    if not asset is PackedScene:
        printerr("Expected a PackedScene")
        quit(1)
        return
    var scene = asset.instantiate()
    var meshes := 0
    var bones := 0
    var clips := PackedStringArray()
    var queue := [scene]
    while not queue.is_empty():
        var node = queue.pop_back()
        if node is MeshInstance3D and node.mesh != null:
            meshes += 1
        if node is Skeleton3D:
            bones += node.get_bone_count()
        if node is AnimationPlayer:
            clips.append_array(node.get_animation_list())
        queue.append_array(node.get_children())
    print("Modara Godot check: ", meshes, " meshes, ", bones, " bones, clips ", clips)
    scene.free()
    quit(0 if meshes > 0 and bones >= 16 and clips.size() >= 2 else 1)
