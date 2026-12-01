<template>
  <dialog ref="dialog" class="library-camera library-cover-crop" aria-label="裁剪封面" @cancel.prevent="emit('cancel')">
    <h2>裁剪封面</h2>
    <div class="library-crop-image">
      <img ref="photo" :src="source.src" alt="待裁剪的图书封面" />
      <svg class="library-crop-outline" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        <polygon :points="corners.map(point => `${point.x * 100},${point.y * 100}`).join(' ')" />
      </svg>
      <button v-for="(point, index) in corners" :key="index" type="button" class="library-crop-handle"
        :style="{ left: `${point.x * 100}%`, top: `${point.y * 100}%` }" :aria-label="labels[index]"
        @pointerdown="startDrag" @pointermove="drag($event, index)" @keydown="moveByKey($event, index)" />
    </div>
    <p class="library-camera-hint">把四个角拖到书的边缘，确认后会重新识别。</p>
    <div class="library-panel-actions">
      <button type="button" class="library-button" @click="emit('cancel')">取消</button>
      <button type="button" class="library-button primary" @click="emit('apply', corners)">确认裁剪</button>
    </div>
  </dialog>
</template>

<script setup>
import { onMounted, ref } from 'vue'
import { validCoverCorners } from './coverCrop.js'

const props = defineProps({ source: { type: HTMLImageElement, required: true }, points: { type: Array, required: true } })
const emit = defineEmits(['apply', 'cancel'])
const dialog = ref(null)
const photo = ref(null)
const corners = ref(props.points.map(point => ({ ...point })))
const labels = ['左上角', '右上角', '右下角', '左下角']
const moves = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }
const clamp = value => Math.max(0, Math.min(1, value))

function moveCorner(index, x, y) {
  const next = corners.value.slice()
  next[index] = { x: clamp(x), y: clamp(y) }
  if (validCoverCorners(next)) corners.value = next
}

function startDrag(event) {
  event.currentTarget.setPointerCapture(event.pointerId)
}

function drag(event, index) {
  if (!event.currentTarget.hasPointerCapture(event.pointerId)) return
  const box = photo.value.getBoundingClientRect()
  if (box.width && box.height) moveCorner(index, (event.clientX - box.left) / box.width, (event.clientY - box.top) / box.height)
}

function moveByKey(event, index) {
  const movement = moves[event.key]
  if (!movement) return
  event.preventDefault()
  const step = event.shiftKey ? 0.035 : 0.01
  const corner = corners.value[index]
  moveCorner(index, corner.x + movement[0] * step, corner.y + movement[1] * step)
}

onMounted(() => dialog.value.showModal())
</script>
