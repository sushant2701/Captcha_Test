from visionflow import start_server

if __name__ == "__main__":
    start_server(
        host="0.0.0.0",
        port=8765,
        ollama_host="127.0.0.1",
        ollama_port=11434,
        model="gemma4:12b",
        api_key="team-secret-key",
    )