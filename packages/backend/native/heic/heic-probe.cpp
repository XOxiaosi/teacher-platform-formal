#include <libheif/heif.h>
#include <libheif/heif_sequences.h>
#include <cstdio>
#include <memory>
#include <vector>

namespace {

struct ContextDeleter {
  void operator()(heif_context* value) const { heif_context_free(value); }
};

struct HandleDeleter {
  void operator()(heif_image_handle* value) const { heif_image_handle_release(value); }
};

void emit_error(const char* code) {
  std::printf("{\"ok\":false,\"code\":\"%s\"}\n", code);
}

}  // namespace

int main(int argc, char** argv) {
  if (argc != 2) {
    emit_error("invalid_image");
    return 0;
  }

  std::unique_ptr<heif_context, ContextDeleter> context(heif_context_alloc());
  if (!context) {
    emit_error("decoder_unavailable");
    return 0;
  }

  const heif_error read_error = heif_context_read_from_file(context.get(), argv[1], nullptr);
  if (read_error.code != heif_error_Ok) {
    emit_error("invalid_image");
    return 0;
  }

  const int image_count = heif_context_get_number_of_top_level_images(context.get());
  if (heif_context_has_sequence(context.get()) || image_count != 1) {
    emit_error("multi_frame_image");
    return 0;
  }

  heif_item_id primary_id = 0;
  const heif_error primary_error = heif_context_get_primary_image_ID(context.get(), &primary_id);
  if (primary_error.code != heif_error_Ok) {
    emit_error("invalid_image");
    return 0;
  }

  std::vector<heif_item_id> image_ids(static_cast<size_t>(image_count));
  if (heif_context_get_list_of_top_level_image_IDs(context.get(), image_ids.data(), image_count) != image_count
      || image_ids.front() != primary_id) {
    emit_error("multi_frame_image");
    return 0;
  }

  heif_image_handle* raw_handle = nullptr;
  const heif_error handle_error = heif_context_get_image_handle(context.get(), primary_id, &raw_handle);
  if (handle_error.code != heif_error_Ok || raw_handle == nullptr) {
    emit_error("invalid_image");
    return 0;
  }
  std::unique_ptr<heif_image_handle, HandleDeleter> handle(raw_handle);

  const int width = heif_image_handle_get_width(handle.get());
  const int height = heif_image_handle_get_height(handle.get());
  if (width < 1 || height < 1) {
    emit_error("invalid_image");
    return 0;
  }

  const int bit_depth = heif_image_handle_get_luma_bits_per_pixel(handle.get());
  const int auxiliary_count = heif_image_handle_get_number_of_auxiliary_images(handle.get(), 0);
  std::printf(
      "{\"ok\":true,\"width\":%d,\"height\":%d,\"bitDepth\":%d,\"alpha\":%s,\"depthImage\":%s,\"auxiliaryImages\":%d}\n",
      width,
      height,
      bit_depth,
      heif_image_handle_has_alpha_channel(handle.get()) ? "true" : "false",
      heif_image_handle_has_depth_image(handle.get()) ? "true" : "false",
      auxiliary_count < 0 ? 0 : auxiliary_count);
  return 0;
}
