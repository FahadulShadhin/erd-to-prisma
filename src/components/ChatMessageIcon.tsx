import chatIcon from '../assets/chat.svg'

type Props = {
  className?: string
}

export default function ChatMessageIcon({ className }: Props) {
  return (
    <img
      className={className}
      src={chatIcon}
      alt=""
      aria-hidden="true"
    />
  )
}
