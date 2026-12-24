Component({
  properties: { props: Object, command: Object },
  observers: {
    command(command) {
      if (command && command.name === 'reset') this.triggerEvent('event', { name: 'change', data: { value: 0 } })
    },
  },
  lifetimes: {
    attached() {
      this.triggerEvent('size', { width: 120, height: 32 })
    },
  },
  methods: {
    add() {
      this.triggerEvent('event', { name: 'change', data: { value: this.data.props.value + 1 } })
    },
  },
})
