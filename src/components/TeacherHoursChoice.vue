<template>
  <div v-if="repeatsStudent" class="teacher-choice" role="status">
    <strong>同一学生再次点名，{{ teacherName || '老师' }}自动另记一次授课</strong>
    <p v-if="showHours && hours">本次新增 {{ hours }} 小时，共 {{ sessions.length + 1 }} 次、{{ total + hours }} 小时。</p>
  </div>
  <fieldset v-else class="teacher-choice" :disabled="disabled">
    <legend>本次是否给{{ teacherName || '老师' }}另记一次授课？</legend>
    <p>本课次已记 {{ sessions.length }} 次<template v-if="showHours">，共 {{ total }} 小时。每次授课最多记 2 小时</template>。</p>
    <label v-for="(session, index) in sessions" :key="session.id ?? 'original'">
      <input type="radio" name="teacher-mode" :value="'merge:' + (session.id ?? '')" v-model="choice" />
      <span>合并计算 · 补到第 {{ index + 1 }} 次授课
        <small><template v-if="session.time">{{ session.time }} 点名 · </template>{{ session.names.slice(0, 3).join('、') }}<template v-if="session.names.length > 3">等 {{ session.names.length }} 人</template><template v-if="showHours"> · 已记 {{ session.hours }} 小时</template></small>
        <small v-if="showHours && hours">合并后共 {{ sessions.length }} 次、{{ total - session.hours + Math.min(session.hours, hours) }} 小时</small>
      </span>
    </label>
    <label>
      <input type="radio" name="teacher-mode" value="separate" v-model="choice" />
      <span>另记一次<span v-if="showHours && hours"> · 新增 {{ hours }} 小时，共 {{ sessions.length + 1 }} 次、{{ total + hours }} 小时</span></span>
    </label>
  </fieldset>
</template>

<script setup>
import { computed } from 'vue'

const props = defineProps({
  teacherName: String, sessions: Array, hours: Number, showHours: Boolean, disabled: Boolean, repeatsStudent: Boolean
})
const choice = defineModel({ type: String })
const total = computed(() => props.sessions.reduce((sum, item) => sum + item.hours, 0))
</script>

<style scoped>
.teacher-choice {
  margin: 0 0 16px;
  min-width: 0;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  padding: 10px 14px;
  font-size: 14px;
  text-align: left;
}
legend { font-weight: 600; padding: 0 4px; }
p { margin: 4px 0; color: var(--color-text-secondary); }
label { display: flex; gap: 8px; align-items: center; padding: 8px 0; cursor: pointer; }
small { display: block; margin-top: 3px; color: var(--color-text-secondary); overflow-wrap: anywhere; }
input[type="radio"] { width: 18px; height: 18px; flex-shrink: 0; accent-color: var(--color-primary); }
</style>
