cmake_minimum_required(VERSION 3.20)
project(teacher_heic_probe LANGUAGES CXX)

foreach(required_var IN ITEMS LIBHEIF_INCLUDE_DIR LIBHEIF_GENERATED_INCLUDE_DIR LIBHEIF_RUNTIME_LIBRARY)
  if(NOT DEFINED ${required_var} OR "${${required_var}}" STREQUAL "")
    message(FATAL_ERROR "${required_var} must point to the pinned local libheif build")
  endif()
endforeach()

add_library(heif_runtime SHARED IMPORTED GLOBAL)
set_target_properties(heif_runtime PROPERTIES
  IMPORTED_LOCATION "${LIBHEIF_RUNTIME_LIBRARY}"
)
if(WIN32)
  if(NOT DEFINED LIBHEIF_IMPORT_LIBRARY OR "${LIBHEIF_IMPORT_LIBRARY}" STREQUAL "")
    message(FATAL_ERROR "LIBHEIF_IMPORT_LIBRARY must point to the MSVC import library")
  endif()
  set_target_properties(heif_runtime PROPERTIES IMPORTED_IMPLIB "${LIBHEIF_IMPORT_LIBRARY}")
endif()

add_executable(heic-probe heic-probe.cpp)
target_compile_features(heic-probe PRIVATE cxx_std_17)
target_include_directories(heic-probe PRIVATE "${LIBHEIF_INCLUDE_DIR}" "${LIBHEIF_GENERATED_INCLUDE_DIR}")
target_link_libraries(heic-probe PRIVATE heif_runtime)
set_target_properties(heic-probe PROPERTIES RUNTIME_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}/bin")
