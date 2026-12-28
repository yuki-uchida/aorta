from ten_runtime import Addon, TenEnv, register_addon_as_extension

from .extension import BenchSTT


@register_addon_as_extension("bench_stt")
class BenchSTTAddon(Addon):
    def on_create_instance(self, ten_env: TenEnv, name: str, context) -> None:
        ten_env.on_create_instance_done(BenchSTT(name), context)
